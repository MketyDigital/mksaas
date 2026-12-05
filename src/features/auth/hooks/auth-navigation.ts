'use client';

// Keep full-page auth redirects while allowing tests to mock navigation without
// replacing the browser's non-configurable Location object.
export function navigateToAuthRoute(path: string): void {
  window.location.assign(path);
}
