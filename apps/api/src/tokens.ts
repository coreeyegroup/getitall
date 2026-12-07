/**
 * Injection tokens shared by the API's modules. Must never: hold values, only names.
 */
export const RUNTIME_ENV = Symbol('RUNTIME_ENV');
export const RELEASE = Symbol('RELEASE');
export const DB_POOL = Symbol('DB_POOL');
