import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization,apikey,content-type,x-client-info,x-claims-token',
  'Access-Control-Allow-Methods': 'POST,OPTIONS',
};
const json = (status: number, message: string) => new Response(JSON.stringify({ message }), {
  status, headers: { ...cors, 'Content-Type': 'application/json' },
});
const maxBytes = 5 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (request.method !== 'POST') return json(405, 'Use POST to upload attachments');
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  try {
    const token = request.headers.get('x-claims-token') || '';
    const { data: actor, error: sessionError } = await db.rpc('app_session', { p_token: token });
    if (sessionError || !actor) return json(401, 'Sign in to add an attachment');
    if (!['Admin', 'Super Admin'].includes(actor.role) || !actor.department_id) return json(403, 'Admin access required');
    if (Number(request.headers.get('content-length')) > maxBytes + 65536) return json(413, 'Maximum file size is 5 MB');

    const form = await request.formData();
    const claimId = form.get('claimId');
    const expenseId = form.get('expenseId');
    const file = form.get('file');
    if (typeof claimId !== 'string' || !/^[a-z0-9-]{1,100}$/i.test(claimId)
      || (expenseId && (typeof expenseId !== 'string' || !uuid.test(expenseId)))) {
      return json(400, 'Choose a valid claim and expense');
    }
    if (!(file instanceof File) || !file.size || file.size > maxBytes) return json(400, 'Choose a file up to 5 MB');
    const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    const startsWith = (bytes: number[]) => bytes.every((value, index) => signature[index] === value);
    const format = startsWith([0x25, 0x50, 0x44, 0x46, 0x2d]) ? { ext: 'pdf', type: 'application/pdf' }
      : startsWith([0xff, 0xd8, 0xff]) ? { ext: 'jpg', type: 'image/jpeg' }
      : startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ? { ext: 'png', type: 'image/png' } : null;
    if (!format) return json(400, 'Choose a PDF, JPEG or PNG file');

    const { data: claim, error: claimError } = await db.from('claims').select('claim_id')
      .eq('claim_id', claimId).eq('department_id', actor.department_id)
      .in('status', ['Submitted', 'Pending Admin Verification']).maybeSingle();
    if (claimError) throw claimError;
    if (!claim) return json(403, 'This claim is no longer available for Admin Verification');
    if (expenseId) {
      const { data: expense, error } = await db.from('expense_items').select('id')
        .eq('claim_id', claimId).eq('id', expenseId).maybeSingle();
      if (error) throw error;
      if (!expense) return json(400, 'The selected expense does not belong to this claim');
    }

    const path = `${claimId}/admin-verification/${crypto.randomUUID()}.${format.ext}`;
    const bucket = db.storage.from('claim-attachments');
    const { error: uploadError } = await bucket.upload(path, file, { contentType: format.type, upsert: false });
    if (uploadError) throw uploadError;

    const { error, status } = await db.rpc('admin_attach_pending_claim_file', {
      p_token: token, p_claim_id: claimId, p_expense_id: expenseId || null, p_path: path,
    });
    if (error) {
      if (status >= 400 && status < 500 && error.code === 'P0001') {
        await bucket.remove([path]);
        return json(409, error.message);
      }
      throw error;
    }
    return json(200, 'Attachment added');
  } catch (error) {
    console.error('Admin attachment upload failed', error);
    return json(500, 'Could not attach the file. Refresh the claim before retrying.');
  }
});
