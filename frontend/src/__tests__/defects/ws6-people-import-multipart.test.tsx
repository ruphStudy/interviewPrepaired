// QA-BL-160 — Institute people import (CSV/XLSX) never uploads the file.
// instituteApi.previewPeopleImport/commitPeopleImport post a FormData through
// an axios instance whose default Content-Type is application/json, so axios
// serialises the FormData to the JSON text {"file":{}} instead of sending a
// multipart body. The backend upload middleware therefore receives no file.
// interviewApi.parseQuestionFile avoids this with headers: { 'Content-Type': undefined }.
import { describe, expect, it } from 'vitest';
import { http } from 'msw';
import instituteApi from '../../api/instituteApi';
import { API, ok, server } from '../../test/fakeBackend';
import { INST } from '../ws6/helpers';

interface Seen {
  contentType: string;
  fileName: string | null;
  fileText: string | null;
}

function captureUpload(path: 'preview' | 'commit') {
  const seen: Seen[] = [];
  server.use(
    http.post(`${API}/organizations/:id/people/import/${path}`, async ({ request }) => {
      const contentType = request.headers.get('content-type') || '';
      let fileName: string | null = null;
      let fileText: string | null = null;
      if (contentType.includes('multipart/form-data')) {
        const file = (await request.formData()).get('file');
        if (file instanceof File) {
          fileName = file.name;
          fileText = await file.text();
        }
      }
      seen.push({ contentType, fileName, fileText });
      return ok({});
    })
  );
  return seen;
}

const CSV = 'name,email,userType\nRavi Kumar,ravi@qa.example.com,STUDENT\n';
const csvFile = () => new File([CSV], 'people.csv', { type: 'text/csv' });

describe('QA-BL-160 people import upload encoding', () => {
  it('[TC-FE-INST-170] preview uploads the chosen file as multipart/form-data under the "file" field', async () => {
    const seen = captureUpload('preview');
    await instituteApi.previewPeopleImport(INST, csvFile());
    expect(seen).toHaveLength(1);
    expect(seen[0].contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(seen[0].fileName).toBe('people.csv');
    expect(seen[0].fileText).toBe(CSV);
  });

  it('[TC-FE-INST-171] commit re-uploads the same file as multipart/form-data', async () => {
    const seen = captureUpload('commit');
    await instituteApi.commitPeopleImport(INST, csvFile());
    expect(seen).toHaveLength(1);
    expect(seen[0].contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(seen[0].fileName).toBe('people.csv');
    expect(seen[0].fileText).toBe(CSV);
  });
});
