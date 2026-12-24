import { SetMetadata } from '@nestjs/common';

export const PUBLIC = Symbol('PUBLIC');

/** Opens a route or a resolver, or all those of a class, to requests without a credential. */
export const Public = () => SetMetadata(PUBLIC, true);
