export function createNavigationRefraction(header: HTMLElement) {
  let surface: SVGSVGElement;
  let dimensions = '';
  const update = () => {
    const root = document.documentElement;
    if (root.dataset.copylcNavDynamic !== 'true' || Number(root.style.getPropertyValue('--copylc-nav-opacity') || 1) >= 1) return;
    const style = getComputedStyle(header);
    const width = Math.round(Number.parseFloat(style.width));
    const height = Math.round(Number.parseFloat(style.height));
    const radius = Math.min(Number.parseFloat(style.borderTopLeftRadius), width / 2, height / 2);
    const band = Number.parseFloat(getComputedStyle(header, '::after').paddingTop);
    const next = `${width}:${height}:${radius}:${band}`;
    if (next === dimensions || !width || !height || !radius) return;
    if (!surface) {
      surface = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      surface.setAttribute('width', '0');
      surface.setAttribute('height', '0');
      surface.setAttribute('aria-hidden', 'true');
      surface.style.position = 'fixed';
      surface.style.pointerEvents = 'none';
      surface.innerHTML = '<defs><filter id="copylc-navigation-glass" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">'
        + '<feImage result="displacement" preserveAspectRatio="none"/>'
        + '<feDisplacementMap in="SourceGraphic" in2="displacement" xChannelSelector="R" yChannelSelector="G"/>'
        + '</filter></defs>';
      document.body.append(surface);
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return;
    const pixels = context.createImageData(width, height);
    for (let row = 0; row < height; row++) {
      for (let column = 0; column < width; column++) {
        const horizontal = column + 0.5 - width / 2;
        const vertical = row + 0.5 - height / 2;
        const offsetX = Math.abs(horizontal) - (width / 2 - radius);
        const offsetY = Math.abs(vertical) - (height / 2 - radius);
        const outsideX = Math.max(offsetX, 0);
        const outsideY = Math.max(offsetY, 0);
        const length = Math.hypot(outsideX, outsideY);
        const distance = length + Math.min(Math.max(offsetX, offsetY), 0) - radius;
        const progress = Math.min(1, Math.max(0, -distance / band));
        const strength = Math.sin(Math.PI * progress);
        const normalX = length ? outsideX / length : Number(offsetX >= offsetY);
        const normalY = length ? outsideY / length : Number(offsetY > offsetX);
        const index = (row * width + column) * 4;
        pixels.data[index] = Math.round((0.5 + Math.sign(horizontal) * normalX * strength / 2) * 255);
        pixels.data[index + 1] = Math.round((0.5 + Math.sign(vertical) * normalY * strength / 2) * 255);
        pixels.data[index + 2] = 128;
        pixels.data[index + 3] = 255;
      }
    }
    context.putImageData(pixels, 0, 0);
    const filter = surface.querySelector('filter');
    filter.setAttribute('x', '0');
    filter.setAttribute('y', '0');
    filter.setAttribute('width', String(width));
    filter.setAttribute('height', String(height));
    const image = surface.querySelector('feImage');
    image.setAttribute('width', String(width));
    image.setAttribute('height', String(height));
    image.setAttribute('href', canvas.toDataURL());
    surface.querySelector('feDisplacementMap').setAttribute('scale', String(radius / 2));
    dimensions = next;
  };
  return { update, dispose: () => surface?.remove() };
}
