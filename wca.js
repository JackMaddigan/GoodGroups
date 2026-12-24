// Talks to the WCA website. Needs an access token in WCA_TOKEN.
const ORIGIN = process.env.WCA_ORIGIN ?? 'https://www.worldcubeassociation.org';

async function request(path, options = {}) {
  const token = process.env.WCA_TOKEN;
  if (!token) throw new Error('Set the WCA_TOKEN environment variable first');
  const response = await fetch(`${ORIGIN}/api/v0/competitions/${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 2000);
    throw new Error(
      `WCA ${options.method ?? 'GET'} failed (${response.status}): ${body}`,
    );
  }
  return response.json();
}

export const getWcif = (id) =>
  request(`${encodeURIComponent(id)}/wcif/version/2`);

// Note that PATCH has no /version/2
export const patchWcif = (id, body) =>
  request(`${encodeURIComponent(id)}/wcif`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
