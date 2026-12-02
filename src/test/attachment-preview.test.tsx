import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AttachmentPreview from '@/components/views/AttachmentPreview';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    storage: {
      from: () => ({
        createSignedUrls: async (paths: string[]) => ({
          data: paths.map((path) => ({ path, signedUrl: `https://files.test/${path}` })),
          error: null,
        }),
        createSignedUrl: vi.fn(),
        download: vi.fn(),
      }),
    },
  },
}));

afterEach(() => cleanup());

describe('AttachmentPreview', () => {
  it('keeps a stable hook order while attachment availability resolves', async () => {
    const { getByTitle, queryByText } = render(
      <AttachmentPreview fileIds={['claim/receipt.jpg']} claimId="claim" compact />,
    );

    await waitFor(() => expect(getByTitle('Download')).toBeInTheDocument());
    expect(queryByText('Checking available attachments…')).not.toBeInTheDocument();
  });
});
