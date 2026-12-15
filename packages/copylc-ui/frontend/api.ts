declare global {
  interface Window {
    HydroExports: typeof import('@hydrooj/ui-default');
  }
}

const api = window.HydroExports;

export const {
  $, addPage, AutoloadPage, ctx, getAvailableLangs, i18n, loadMonaco, Notification, request, Socket,
} = api;
