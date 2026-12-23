import base from '@jsisques/eslint-config';

// No `ddd()` here: the kit is organized by NestJS module, not by DDD layer.
export default [{ ignores: ['dist/', 'coverage/'] }, ...base()];
