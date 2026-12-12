import { serveFile, HttpError } from '../lib/server.js';

export default async function handler(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    await serveFile(req, res, url.searchParams.get('id'));
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (!(e instanceof HttpError)) console.error(e);
    res.statusCode = status;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(e instanceof HttpError ? e.message : 'Erro interno');
  }
}
