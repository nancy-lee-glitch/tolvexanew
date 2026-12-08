import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import url from 'url';
import { defineConfig, type Plugin } from 'vite';

function apiDevMiddleware(): Plugin {
  return {
    name: 'api-dev-middleware',
    configureServer(server) {
      server.middlewares.use(async (req: any, res: any, next: any) => {
        if (!req.url?.startsWith('/api/')) return next();
        const parsedUrl = url.parse(req.url, true);
        const pathname = (parsedUrl.pathname || '').replace(/\/$/, '');

        let routeFile = '';
        if (pathname === '/api/auth/register') routeFile = './api/auth/register.ts';
        else if (pathname === '/api/admin/users') routeFile = './api/admin/users.ts';
        else if (pathname === '/api/admin/vip-codes') routeFile = './api/admin/vip-codes.ts';
        else if (pathname === '/api/admin/pricing') routeFile = './api/admin/pricing.ts';
        else if (pathname === '/api/admin/settings' || pathname === '/api/settings') routeFile = './api/admin/settings.ts';
        else if (pathname === '/api/admin/blog') routeFile = './api/admin/blog.ts';
        else if (pathname === '/api/admin/orders') routeFile = './api/admin/orders.ts';
        else if (pathname === '/api/admin/audit') routeFile = './api/admin/audit.ts';
        else if (pathname === '/api/signals/log') routeFile = './api/signals/log.ts';
        else if (pathname === '/api/signals/settle') routeFile = './api/signals/settle.ts';
        else if (pathname === '/api/signals/scan-access') routeFile = './api/signals/scan-access.ts';
        else if (pathname === '/api/payments/billing') routeFile = './api/payments/billing.ts';
        else if (pathname === '/api/payments/config-status') routeFile = './api/payments/config-status.ts';
        else if (pathname === '/api/payments/create') routeFile = './api/payments/create.ts';
        else if (pathname === '/api/payments/direct') routeFile = './api/payments/direct.ts';
        else if (pathname === '/api/payments/ipn') routeFile = './api/payments/ipn.ts';
        else if (pathname === '/api/payments/status') routeFile = './api/payments/status.ts';
        else if (pathname === '/api/health') routeFile = './api/health.ts';
        else if (pathname === '/api/admin/health') routeFile = './api/admin/health.ts';
        else if (pathname === '/api/alerts') routeFile = './api/alerts/index.ts';
        else if (pathname === '/api/alerts/evaluate') routeFile = './api/alerts/evaluate.ts';
        else if (pathname === '/api/push/subscribe') routeFile = './api/push/subscribe.ts';
        else if (pathname === '/api/cron/emails') routeFile = './api/cron/emails.ts';
        else if (pathname === '/api/account/export') routeFile = './api/account/export.ts';
        else if (pathname === '/api/account/delete') routeFile = './api/account/delete.ts';
        else if (pathname === '/api/history/refresh') routeFile = './api/history/refresh.ts';

        if (routeFile) {
          try {
            if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
              const buffers: any[] = [];
              for await (const chunk of req) {
                buffers.push(chunk);
              }
              const data = Buffer.concat(buffers).toString();
              if (data) {
                try {
                  req.body = JSON.parse(data);
                } catch {
                  req.body = data;
                }
              } else {
                req.body = {};
              }
            } else {
              req.body = {};
            }

            req.query = parsedUrl.query || {};

            res.status = (code: number) => {
              res.statusCode = code;
              return res;
            };
            res.json = (obj: any) => {
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify(obj));
            };

            const mod = await server.ssrLoadModule(routeFile);
            return await mod.default(req, res);
          } catch (err: any) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            return res.end(JSON.stringify({ ok: false, error: err?.message || 'Server error' }));
          }
        }
        next();
      });
    },
  };
}

function swBuildHashPlugin(): Plugin {
  return {
    name: 'sw-build-hash',
    apply: 'build',
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist');
      const swPath = path.join(distDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const hash = crypto.createHash('sha256');
      const assetsDir = path.join(distDir, 'assets');
      if (fs.existsSync(assetsDir)) {
        const files = fs.readdirSync(assetsDir).sort();
        for (const f of files) {
          hash.update(f);
        }
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        hash.update(fs.readFileSync(indexHtml));
      }
      const buildHash = hash.digest('hex').slice(0, 10);
      const swContent = fs.readFileSync(swPath, 'utf8');
      const stamped = swContent.replaceAll('__BUILD_HASH__', buildHash);
      fs.writeFileSync(swPath, stamped, 'utf8');
    },
  };
}

function fontPreloadPlugin(): Plugin {
  const TARGET_FONT_PREFIXES = [
    'inter-latin-wght-normal',
    'jetbrains-mono-latin-400-normal',
    'jetbrains-mono-latin-700-normal',
  ];

  return {
    name: 'self-hosted-font-preload',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx?.bundle) return html;
        const preloadTags: string[] = [];
        const fileNames = Object.keys(ctx.bundle).sort();
        for (const prefix of TARGET_FONT_PREFIXES) {
          const match = fileNames.find(
            (name) => name.includes(prefix) && name.endsWith('.woff2')
          );
          if (match) {
            const href = match.startsWith('/') ? match : `/${match}`;
            preloadTags.push(
              `    <link rel="preload" as="font" type="font/woff2" href="${href}" crossorigin />`
            );
          }
        }
        if (preloadTags.length === 0) return html;
        return html.replace('</head>', `${preloadTags.join('\n')}\n  </head>`);
      },
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      apiDevMiddleware(),
      fontPreloadPlugin(),
      swBuildHashPlugin(),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
      dedupe: ['react', 'react-dom'],
    },
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client'],
    },
    build: {
      sourcemap: 'hidden' as const,
    },
    server: {
      port: 3000,
      host: '0.0.0.0',
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
