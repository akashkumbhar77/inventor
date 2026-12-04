import { Store } from 'lucide-react';

/** Shop name and mark, shown above the sign-in and setup forms. */
export function Brand() {
  return (
    <div className="auth-brand">
      <span className="brand-mark" aria-hidden="true"><Store size={20} /></span>
      <span><strong>Sairaj Electronics</strong><small>Owner workspace</small></span>
    </div>
  );
}
