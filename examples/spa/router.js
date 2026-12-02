const pages = new Map([
  ['/', ['SPA 首页', '通过项目链接查看客户端路由。']],
  ['/projects/example', ['项目详情', '这个深链接支持直接访问、刷新和前进后退。']],
]);

function render() {
  const [title, description] = pages.get(location.pathname) ?? ['页面不存在', '返回首页继续浏览。'];
  document.querySelector('h1').textContent = title;
  document.querySelector('main p').textContent = description;
  for (const link of document.querySelectorAll('nav a')) {
    if (link.pathname === location.pathname) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

document.querySelector('nav').addEventListener('click', event => {
  const link = event.target.closest('a');
  if (!link || event.defaultPrevented || event.button !== 0 ||
      event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  history.pushState(null, '', link.pathname);
  render();
});
window.addEventListener('popstate', render);
render();
