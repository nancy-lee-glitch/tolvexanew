import { z } from 'zod';
import { authenticateRequest } from '../../_lib/auth.js';
import { checkRateLimit } from '../../_lib/rateLimit.js';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';

function isSafeHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host === '0.0.0.0' ||
      host === '[::1]'
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

const DirectOrderSchema = z.object({
  packageId: z.union([
    z.number().int().positive(),
    z.string().trim().regex(/^\d+$/, 'Invalid packageId.'),
  ]),
  txHash: z
    .string()
    .trim()
    .min(10, 'Transaction hash must be at least 10 characters.')
    .max(255, 'Transaction hash is too long.')
    .regex(/^[A-Za-z0-9:_-]+$/, 'Transaction hash contains invalid characters.'),
  proofUrl: z
    .string()
    .trim()
    .max(500)
    .optional()
    .nullable()
    .refine((val) => !val || isSafeHttpsUrl(val), {
      message: 'proofUrl must be a valid public https:// URL.',
    }),
  notes: z.string().trim().max(300).optional(),
});

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }

  const auth = await authenticateRequest(req);
  if (!auth || !auth.userId) {
    return res.status(401).json({
      ok: false,
      error: 'Please sign in before submitting a direct wallet transfer.',
    });
  }

  const rateCheck = await checkRateLimit(`pay_direct:${auth.userId}`, 8, 300, true);
  if (!rateCheck.allowed) {
    return res.status(429).json({
      ok: false,
      error: 'Too many direct transfer submissions. Please wait a few minutes.',
    });
  }

  const parsed = DirectOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: parsed.error.issues[0]?.message || 'Invalid direct payment payload.',
    });
  }

  const packageIdNum = Number(parsed.data.packageId);
  const packageIdStr = String(packageIdNum);

  try {
    const supabase = getSupabaseAdmin();

    const { data: pkg, error: pkgErr } = await supabase
      .from('pricing_packages')
      .select('id, name, type, price_usd, is_active')
      .eq('id', packageIdNum)
      .maybeSingle();

    if (pkgErr || !pkg || !pkg.is_active) {
      return res.status(404).json({ ok: false, error: 'Selected package not found or inactive.' });
    }

    const { data: existingPending } = await supabase
      .from('direct_orders')
      .select('id')
      .eq('user_id', auth.userId)
      .eq('package_id', packageIdStr)
      .eq('status', 'PENDING')
      .maybeSingle();

    if (existingPending) {
      return res.status(409).json({
        ok: false,
        error: 'You already have a pending direct payment for this package awaiting review.',
      });
    }

    const { data: inserted, error: insertErr } = await supabase
      .from('direct_orders')
      .insert({
        user_id: auth.userId,
        package_id: packageIdStr,
        amount: Number(pkg.price_usd),
        tx_hash: parsed.data.txHash,
        proof_url: parsed.data.proofUrl || null,
        reviewer_notes: parsed.data.notes || null,
        status: 'PENDING',
      })
      .select('id, status, amount, created_at')
      .single();

    if (insertErr) {
      if (insertErr.code === '23505') {
        return res.status(409).json({
          ok: false,
          error: 'You already have a pending direct payment for this package awaiting review.',
        });
      }
      console.error('[Direct Order Insert Error]', insertErr.message);
      return res.status(500).json({ ok: false, error: 'Unable to submit direct order.' });
    }

    return res.status(201).json({
      ok: true,
      orderId: String(inserted.id),
      status: inserted.status,
      amount: Number(inserted.amount),
      message: 'Transfer submitted successfully! Status: Pending Verification.',
    });
  } catch (err: any) {
    console.error('[Payments Direct Exception]', err?.message || err);
    return res.status(500).json({
      ok: false,
      error: 'Unable to submit direct wallet transfer right now.',
    });
  }
}
