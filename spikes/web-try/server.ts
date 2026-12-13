const html = await Bun.file(new URL("./index.html", import.meta.url)).text();
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }) });
await Bun.write(new URL("./url.txt", import.meta.url), server.url.href);
console.log(server.url.href);
