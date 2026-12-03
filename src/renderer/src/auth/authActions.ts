export function signOutRowe(): void {
  void window.api.signOut().catch(() => undefined)
}
