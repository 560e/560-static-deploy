import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

function Application() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const update = () => setPath(location.pathname);
    addEventListener('popstate', update);
    return () => removeEventListener('popstate', update);
  }, []);
  const detail = path === '/guide/chapter-one';
  return <main style={{ maxWidth: 720, margin: '4rem auto', padding: '1rem', fontFamily: 'system-ui' }}>
    <nav>{[['/', '首页'], ['/guide/chapter-one', '第一章']].map(([href, label]) =>
      <a key={href} href={href} style={{ marginRight: '1rem' }} onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        history.pushState(null, '', href);
        setPath(href);
      }}>{label}</a>)}</nav>
    <h1>{detail ? '第一章 · React 深层路由' : '560 React SPA 验收'}</h1>
    <p>当前路径 <code>{path}</code></p>
  </main>;
}

createRoot(document.getElementById('app')).render(<Application />);
