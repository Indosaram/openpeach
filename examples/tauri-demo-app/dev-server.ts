import path from 'node:path';

const port = Number(process.env.PORT ?? 1420);
const indexHtmlPath = path.join(import.meta.dir, 'index.html');

const server = Bun.serve({
  hostname: '127.0.0.1',
  port,
  fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response(Bun.file(indexHtmlPath), {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        },
      });
    }
    return new Response('Not Found', { status: 404 });
  },
});

console.log(`Tauri demo dev server listening on http://127.0.0.1:${server.port}`);
