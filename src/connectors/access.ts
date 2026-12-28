// Treat an explicit denial differently from an incomplete page or an offline server.
// Never include the response body or credentials in the renderer error.
export class AccessDenied extends Error {
  constructor(status: 401 | 403) {
    super('Helpdesk returned HTTP ' + status + '. Check access and reconnect.')
  }
}
export function checkAccess(status: number) {
  if (status === 401 || status === 403) throw new AccessDenied(status)
}
