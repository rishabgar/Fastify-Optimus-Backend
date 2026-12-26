import assert from "node:assert/strict";
import { STATUS_CODES } from "node:http";

export function savePostmanExamples(collection, run, selectedFolders) {
  let captured = 0;

  function withResponse(item) {
    if (item.item) return { ...item, item: item.item.map(withResponse) };
    const observed = run.entries[captured++];
    assert.ok(observed, `Missing captured response for ${item.name}`);
    assert.equal(observed.name, item.name);
    assert.equal(observed.method, item.request.method);
    const { status, body, contentType, cacheControl, responseTimeMs } = observed;
    const response = Number.isInteger(status) ? [{
      name: `Observed HTTP ${status}`,
      originalRequest: item.request,
      status: STATUS_CODES[status] ?? String(status),
      code: status,
      _postman_previewlanguage: "json",
      header: [
        ...(contentType ? [{ key: "Content-Type", value: contentType }] : []),
        ...(cacheControl ? [{ key: "Cache-Control", value: cacheControl }] : []),
      ],
      cookie: [],
      responseTime: responseTimeMs,
      body: body === undefined ? "" : JSON.stringify(body, null, 2),
    }] : [];
    return { ...item, response };
  }

  const selected = selectedFolders ? collection.item.filter(({ name }) => selectedFolders.includes(name)) : collection.item;
  const item = selected.map(withResponse);
  assert.equal(captured, run.entries.length, `Captured requests did not match ${run.target}`);
  return { name: run.target, item };
}
