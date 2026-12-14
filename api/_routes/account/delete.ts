import { z } from 'zod';
import { authenticateRequest, type AuthContext } from '../../_lib/auth.js';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';
import { captureApiError } from '../../_lib/sentry.js';

const DeleteAccountSchema = z.object({
  confirmText: z.literal('DELETE'),
});

export function createAccountDeleteHandler(overrideDeps?: {
  authFn?: (req: any) => Promise<AuthContext | null>;
  getAdmin?: () => any;
}) {
  return async function handler(req: any, res: any) {
    if (req.method !== 'POST' && req.method !== 'DELETE') {
      res.setHeader('Allow', 'POST, DELETE');
      return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    }

    try {
      const authFn = overrideDeps?.authFn ?? authenticateRequest;
      const auth = await authFn(req);
      if (!auth) {
        return res.status(401).json({ ok: false, error: 'Sign in required.' });
      }

      if (auth.role === 'ADMIN' || auth.isAdmin) {
        return res.status(403).json({
          ok: false,
          error: 'Administrator accounts cannot self-delete to protect platform operations.',
        });
      }

      const rawBody =
        typeof req.body === 'string'
          ? (() => {
              try {
                return JSON.parse(req.body);
              } catch {
                return {};
              }
            })()
          : req.body || {};

      const parsed = DeleteAccountSchema.safeParse(rawBody);
      if (!parsed.success) {
        return res.status(400).json({
          ok: false,
          error: parsed.error.issues[0]?.message || 'Type DELETE to confirm account deletion.',
        });
      }

      const supabase = overrideDeps?.getAdmin ? overrideDeps.getAdmin() : getSupabaseAdmin();

      // Remove user-owned records across application tables before deleting user + auth identity
      const ownedTables = [
        'alert_events',
        'alerts',
        'push_subscriptions',
        'journal_entries',
        'signals',
        'credit_ledger',
        'direct_orders',
        'payment_orders',
        'email_logs',
      ];

      for (const table of ownedTables) {
        const { error: delErr } = await supabase.from(table).delete().eq('user_id', auth.userId);
        if (delErr) {
          throw new Error(`Failed clearing ${table}: ${delErr.message}`);
        }
      }

      const { error: profileDelErr } = await supabase
        .from('users')
        .delete()
        .eq('id', auth.userId);

      if (profileDelErr) {
        throw new Error(`Failed removing profile: ${profileDelErr.message}`);
      }

      const { error: authDelErr } = await supabase.auth.admin.deleteUser(auth.authUserId);
      if (authDelErr) {
        throw new Error(`Failed deleting auth user: ${authDelErr.message}`);
      }

      return res.status(200).json({
        ok: true,
        deleted: true,
        message: 'Your account and personal records have been permanently deleted.',
      });
    } catch (err: any) {
      await captureApiError(err, { source: 'api', route: '/api/account/delete' });
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Account deletion failed. Please contact support.',
      });
    }
  };
}

export default createAccountDeleteHandler();
