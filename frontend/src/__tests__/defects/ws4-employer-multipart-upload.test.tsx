// QA-BL-160 — Employer people import and candidate resume upload never send the file.
// The employerApi axios instance has a default `Content-Type: application/json`, so axios
// serialises the FormData to the JSON text {"file":{}} / {"resume":{}} instead of a
// multipart body; the backend upload middleware (multer) receives no file. interviewApi
// avoids this with headers: { 'Content-Type': undefined }. Same root cause as
// QA-BL-160 (institute people import), here for the employer API.
import { describe, expect, it } from 'vitest';
import { http } from 'msw';
import employerApi from '../../api/employerApi';
import { API, ok, server } from '../../test/fakeBackend';
import { ORG } from '../ws4/helpers';

interface Seen {
  contentType: string;
  fileName: string | null;
  fileText: string | null;
}

async function inspect(request: Request, field: string): Promise<Seen> {
  const contentType = request.headers.get('content-type') || '';
  if (!contentType.startsWith('multipart/form-data')) return { contentType, fileName: null, fileText: null };
  const form = await request.formData();
  const file = form.get(field);
  return file instanceof File ? { contentType, fileName: file.name, fileText: await file.text() } : { contentType, fileName: null, fileText: null };
}

const csv = () => new File(['type,email\nrecruiter,r@qa.example.com\n'], 'people.csv', { type: 'text/csv' });

describe('QA-BL-160 employer uploads are sent as multipart with the file', () => {
  it('[TC-FE-EMP-152] people import preview and commit send the chosen CSV as a multipart "file" part', async () => {
    const seen: Seen[] = [];
    server.use(
      http.post(`${API}/organizations/${ORG}/employer-people/import/preview`, async ({ request }) => {
        seen.push(await inspect(request, 'file'));
        return ok({ summary: { total: 1, valid: 1, invalid: 0 }, rows: [] });
      }),
      http.post(`${API}/organizations/${ORG}/employer-people/import/commit`, async ({ request }) => {
        seen.push(await inspect(request, 'file'));
        return ok({ summary: { total: 1, created: 1, failed: 0 }, rows: [] });
      })
    );
    await employerApi.previewPeopleImport(ORG, csv());
    await employerApi.commitPeopleImport(ORG, csv());
    expect(seen).toHaveLength(2);
    for (const s of seen) {
      expect(s.contentType).toMatch(/^multipart\/form-data; boundary=/);
      expect(s.fileName).toBe('people.csv');
      expect(s.fileText).toContain('recruiter,r@qa.example.com');
    }
  });

  it('[TC-FE-EMP-153] candidate resume upload sends the PDF as a multipart "resume" part', async () => {
    let seen: Seen | null = null;
    server.use(
      http.post(`${API}/organizations/${ORG}/candidates/cand-1/resumes`, async ({ request }) => {
        seen = await inspect(request, 'resume');
        return ok({ resume: { id: 'res-1' } }, 201);
      })
    );
    await employerApi.uploadCandidateResume(ORG, 'cand-1', new File(['%PDF-1.4 cv'], 'cv.pdf', { type: 'application/pdf' }));
    expect(seen).toEqual({ contentType: expect.stringMatching(/^multipart\/form-data; boundary=/), fileName: 'cv.pdf', fileText: '%PDF-1.4 cv' });
  });
});
