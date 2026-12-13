// This is the only Vercel function. vercel.json rewrites every /api/* path to it.
import { handler } from './_handler.js';

export default handler;
