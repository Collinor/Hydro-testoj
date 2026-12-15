export function prepareSidebars() {
  if (!document.documentElement.classList.contains('copylc-ui')) return;
  const metadata = document.querySelector('.copylc-problem-metadata');
  const problemMenu = document.querySelector('.copylc-problem-actions .section--problem-sidebar');
  if (metadata && problemMenu) problemMenu.after(metadata);
  document.querySelectorAll<HTMLElement>(
    '.row > .medium-2.columns > [data-sticky], .row > .medium-3.columns > [data-sticky],'
    + ' .row > .medium-2.columns[data-sticky], .row > .medium-3.columns[data-sticky]',
  ).forEach((sidebar) => {
    sidebar.setAttribute('data-copylc-sticky', sidebar.getAttribute('data-sticky'));
    sidebar.removeAttribute('data-sticky');
  });
}
