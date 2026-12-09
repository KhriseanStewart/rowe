export type DataError = { message?: string; code?: string }

/** Keep database internals out of user-facing IPC errors; preserve recoverable actions. */
export function dataErrorMessage(error: DataError): string {
  if (['PT401', 'PGRST301', 'PGRST303'].includes(error.code ?? ''))
    return 'Your session has expired. Sign in again to continue.'
  if (
    ['PGRST106', 'PGRST202', 'PGRST204', 'PGRST205', '42P01', '42703', '42883'].includes(
      error.code ?? ''
    )
  )
    return 'Rowe’s data service is not ready. Please try again shortly.'
  if (error.code === '23505') return 'This item already exists. Refresh and try again.'
  if (error.code === '23503')
    return 'This project changed while you were working. Refresh your library and try again.'
  if (error.code === '23514' || error.code === '22003')
    return 'Some details are not valid. Check them and try again.'
  if (error.code === 'PT400') return error.message || 'Check these details and try again.'
  if (/fetch|network|timeout|timed out|abort/i.test(error.message ?? ''))
    return 'Could not reach Rowe’s data service. Check your connection and try again.'
  if (error.code === '42501')
    return 'You do not have access to this data. Sign in again and try again.'
  return 'Could not load or save this data. Please try again.'
}
