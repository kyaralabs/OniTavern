import path from 'node:path';
import fs from 'node:fs';

import { requestPath, sendFile } from '../routing.js';

/** @type {import('../routing.js').Middleware} */
export function userCssMiddleware(c, next) {
    if (c.req.method === 'GET' && requestPath(c.env.incoming) === '/css/user.css') {
        const userCssPath = path.resolve(path.join(globalThis.DATA_ROOT, '_css', 'user.css'));
        if (fs.existsSync(userCssPath)) {
            return sendFile(c, userCssPath);
        }
    }
    return next();
}

export default userCssMiddleware;
