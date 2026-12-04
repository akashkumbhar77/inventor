import { OWNER_BUILD, OWNER_VERSION } from './version.js';

/** Shop name and badge, shown above the sign-in and setup forms. */
export function Brand() {
  return (
    <div className="auth-brand">
      <span className="sme-badge" aria-hidden="true">SME</span>
      <span><strong>Sairaj Mobile Store &amp; Electronics</strong><small>Owner's desk, version {OWNER_VERSION} ({OWNER_BUILD})</small></span>
    </div>
  );
}
