import {
    avatar, Context, Handler, PRIV, UserModel,
} from 'hydrooj';

export function publicProfile(user: InstanceType<typeof UserModel.User>) {
    const avatarUrl = avatar(user.avatar, 120);
    return {
        _id: user._id, uname: user.uname, avatar: `url:${avatarUrl}`, avatarUrl,
        rp: user.rp ?? 0, rank: user.rank,
    };
}

export function applyProfilePrivacy(ctx: Context) {
    ctx.effect(() => {
        const original = UserModel.User.prototype.serialize;
        UserModel.User.prototype.serialize = function serialize(handler?: Handler) {
            if (handler?.user?._id === 0 && this._id !== 0) return publicProfile(this);
            return original.call(this, handler);
        };
        return () => { UserModel.User.prototype.serialize = original; };
    });
    ctx.on('handler/before/UserDetail', (handler: Handler) => {
        handler.response.addHeader('Cache-Control', 'private, no-store');
    });
    ctx.on('handler/before/Api', (handler: Handler) => {
        handler.response.addHeader('Cache-Control', 'private, no-store');
    });
    ctx.on('handler/before/ActivityDay', (handler: Handler) => {
        handler.response.addHeader('Cache-Control', 'private, no-store');
        if (!handler.user._id) handler.checkPriv(PRIV.PRIV_USER_PROFILE);
    });
    ctx.on('handler/finish/UserDetail', (handler: Handler) => {
        if (handler.user._id || handler.response.template !== 'user_detail.html') return;
        const basic = publicProfile(handler.response.body.udoc);
        handler.response.body = { udoc: basic };
        handler.UiContext.udoc = basic;
        delete handler.UiContext.copylcActivity;
    });
}
