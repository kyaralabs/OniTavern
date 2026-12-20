import path from 'node:path';
import fs from 'node:fs';

import { type Middleware, requestPath, sendFile } from '../routing.ts';

export const userCssMiddleware: Middleware = (c, next) => {
    if (c.req.method === 'GET' && requestPath(c.env.incoming) === '/css/user.css') {
        const userCssPath = path.resolve(globalThis.DATA_ROOT, '_css', 'user.css');
        if (fs.existsSync(userCssPath)) {
            return sendFile(c, userCssPath);
        }
    }
    return next();
};
