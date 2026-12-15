export function readBubbleVisibility() {
    const snapshot = window.copylcBubbleRuntime.snapshot();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    return snapshot.circles.filter((circle) => circle.delay === 0 && circle.opacity > 0.1
        && circle.time > circle.duration * circle.fade && circle.time < circle.duration * (1 - circle.fade))
        .map((circle) => {
            const element = [...document.querySelectorAll('.copylc-bubble')]
                .find((item) => item.dataset.copylcBubbleId === circle.id);
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = getComputedStyle(element).color;
            context.fillRect(0, 0, 1, 1);
            return { id: circle.id, expected: circle.opacity, actual: element.classList.contains('copylc-bubble--dither')
                ? context.getImageData(0, 0, 1, 1).data[3] / 255 : Number(getComputedStyle(element).opacity) };
        });
}
