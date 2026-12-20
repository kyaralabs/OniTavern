import { z } from 'zod';

// Provider settings also come from form controls and older presets.
export const identifier = z.union([z.string(), z.number()]);
export const text = z.string().nullish();
export const numeric = z.union([z.number(), z.string().refine((value) => Number.isFinite(Number(value)))]);
export const flag = z.union([z.boolean(), z.number(), z.string()]).nullish();
export const proxy = { reverse_proxy: text, proxy_password: text };
export const caption = { ...proxy, image: z.string(), prompt: text, model: text };
