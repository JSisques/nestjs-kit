import { SetMetadata } from '@nestjs/common';

export const PUBLIC = Symbol('PUBLIC');

/** Opens a route, or every route of a controller, to requests without a credential. */
export const Public = () => SetMetadata(PUBLIC, true);
