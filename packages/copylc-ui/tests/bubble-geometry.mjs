import assert from 'node:assert/strict';

export function assertBubbleTimeline(circles) {
    assert.equal(new Set(circles.map((circle) => circle.id)).size, circles.length);
    for (const circle of circles) {
        assert.ok(circle.diameter > 0 && circle.expansion >= 1);
        assert.ok(circle.duration > 0 && circle.time >= 0 && circle.time <= circle.duration + circle.delay);
        assert.ok(circle.opacity >= 0 && circle.opacity <= 0.7);
        assert.equal(circle.path[0].offset, 0);
        assert.equal(circle.path.at(-1).offset, 1);
        let previous = -1;
        for (const point of circle.path) {
            assert.ok([point.x, point.y, point.offset].every(Number.isFinite));
            assert.ok(point.offset >= previous && point.offset <= 1);
            previous = point.offset;
        }
    }
}

export function readBubbleGeometry() {
    return window.copylcBubbleRuntime.snapshot().circles;
}
