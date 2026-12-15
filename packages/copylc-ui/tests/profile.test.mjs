import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { test } from 'node:test';
import { packageRoot, PRIV } from './helpers.mjs';
import { renderProfile } from './profile-fixture.mjs';

function privacy() {
    class User {
        constructor() {
            Object.assign(this, {
                _id: 2, uname: 'Profile Test', avatar: 'gravatar:secret@example.org', rp: 20.125, rank: 1,
                mail: 'secret@example.org', bio: 'private biography', nSubmit: 19,
            });
        }

        serialize(handler) {
            return { ...this, privateAllowed: !!handler?.user?.hasPerm() };
        }
    }
    const original = User.prototype.serialize;
    const hooks = new Map();
    let dispose;
    const compiledModule = { exports: {} };
    runInNewContext(transformSync(readFileSync(resolve(packageRoot, 'rendering/profile.ts'), 'utf8'), {
        loader: 'ts', format: 'cjs',
    }).code, {
        module: compiledModule, exports: compiledModule.exports,
        require: (name) => {
            assert.equal(name, 'hydrooj');
            return { UserModel: { User }, PRIV, avatar: () => 'https://avatar.example.org/hash' };
        },
    });
    compiledModule.exports.applyProfilePrivacy({
        effect: (callback) => { dispose = callback(); },
        on: (name, callback) => { hooks.set(name, callback); },
    });
    return { User, original, hooks, dispose };
}

test('guest serialization exposes only basic identity and RP without modifying cached users', () => {
    const { User, original, dispose } = privacy();
    const user = new User();
    const originalKeys = Object.keys(user);
    const guest = { user: { _id: 0 } };
    for (const isPrivate of [false, true]) {
        user._isPrivate = isPrivate;
        const result = user.serialize(guest);
        assert.deepEqual(Object.keys(result).sort(), ['_id', 'avatar', 'avatarUrl', 'rank', 'rp', 'uname']);
        assert.equal(JSON.stringify(result).includes('secret'), false);
        assert.equal(result.rp, 20.125);
    }
    assert.equal(user.mail, 'secret@example.org');
    assert.deepEqual(Object.keys(user).filter((key) => key !== '_isPrivate'), originalKeys);
    for (const allowed of [false, true]) {
        const handler = { user: { _id: 1, hasPerm: () => allowed } };
        assert.deepEqual(user.serialize(handler), original.call(user, handler));
    }
    assert.deepEqual(user.serialize(), original.call(user));
    dispose();
    assert.equal(User.prototype.serialize, original);
});

test('profile finish removes detail payload and activity context while authenticated responses stay intact', () => {
    const { User, hooks, dispose } = privacy();
    const finish = hooks.get('handler/finish/UserDetail');
    const handler = {
        user: { _id: 0 }, UiContext: { copylcActivity: { days: ['secret'] } },
        response: { template: 'user_detail.html', body: {
            udoc: new User(), copylcActivity: { days: ['secret'] }, pdocs: ['secret'], tags: ['secret'], tdocs: ['secret'],
        } },
    };
    finish(handler);
    assert.deepEqual(Object.keys(handler.response.body), ['udoc']);
    assert.deepEqual(Object.keys(handler.UiContext), ['udoc']);
    assert.equal(JSON.stringify(handler).includes('secret'), false);
    const body = { udoc: new User(), copylcActivity: { days: ['authenticated'] } };
    handler.response.body = body;
    handler.user._id = 2;
    finish(handler);
    assert.equal(handler.response.body, body);
    for (const name of ['UserDetail', 'Api', 'ActivityDay']) {
        const headers = {};
        hooks.get(`handler/before/${name}`)({ user: { _id: 2 }, response: { addHeader: (key, value) => { headers[key] = value; } } });
        assert.equal(headers['Cache-Control'], 'private, no-store');
    }
    assert.throws(() => hooks.get('handler/before/ActivityDay')({
        user: { _id: 0 }, response: { addHeader() {} },
        checkPriv: (privilege) => { assert.equal(privilege, PRIV.PRIV_USER_PROFILE); throw new Error('login required'); },
    }), /login required/);
    dispose();
});

test('profile template omits guest details and keeps message links styled as buttons after login', () => {
    const guest = renderProfile(false);
    assert.match(guest.html, /Profile Test/);
    assert.match(guest.html, /20\.13/);
    assert.match(guest.html, /Rank/);
    assert.doesNotMatch(guest.html, /private biography|secret@example|private timestamp|data-copylc-activity|Send Message/);
    assert.equal(guest.context.UiContext.copylcActivity, undefined);
    const member = renderProfile(true);
    assert.match(member.html, /private biography/);
    assert.match(member.html, /<a class="copylc-button" href="\/home_messages">Send Message<\/a>/);
    assert.match(member.html, /<button class="copylc-button"[^>]+>Copy Email<\/button>/);
    assert.ok(member.context.UiContext.copylcActivity);
});
