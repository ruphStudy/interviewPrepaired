import type { AxiosRequestConfig } from 'axios';

/**
 * Multipart (file upload) helpers for the axios API clients (QA-BL-160).
 *
 * The API clients create their axios instances with a default
 * `Content-Type: application/json`. With that default, axios's
 * transformRequest serialises a FormData body to JSON (`{"file":{}}`), so the
 * request carries no file part and the backend upload middleware (multer)
 * receives nothing. Uploads must therefore clear the instance default for the
 * request, letting the browser set `multipart/form-data; boundary=...` itself.
 * Never set the multipart Content-Type by hand: the boundary would be missing.
 */

export type MultipartFieldValue = string | Blob | null | undefined;

/**
 * Builds a FormData body from the given fields, in order. `null`/`undefined`
 * and empty-string values are skipped, so optional text fields are only sent
 * when they have a value. A File keeps its own file name.
 */
export function buildMultipartBody(fields: Record<string, MultipartFieldValue>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (value === null || value === undefined || value === '') continue;
    formData.append(name, value);
  }
  return formData;
}

/**
 * Request config for posting a FormData body on a JSON-default axios instance.
 * Returns a new object each call; `config` is merged in, with its own headers
 * kept apart from Content-Type.
 */
export function multipartRequestConfig(config: AxiosRequestConfig = {}): AxiosRequestConfig {
  return {
    ...config,
    headers: { ...(config.headers as Record<string, unknown> | undefined), 'Content-Type': undefined },
  } as AxiosRequestConfig;
}
