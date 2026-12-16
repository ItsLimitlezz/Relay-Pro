// OpenAPI paths and schemas of CTD OBS on the server (v1.23, api/obs-local.ts), merged into openapi.ts.

import { OBS_LOCAL_READER_USER, OBS_LOCAL_SRT_LATENCY_MS } from '../../../shared/obs-local.js';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: object) => ({ 'application/json': { schema } });
const problem = (description: string) => ({ description, content: { 'application/problem+json': { schema: ref('Problem') } } });
const str = { type: 'string' };
const bool = { type: 'boolean' };
const nullable = (schema: object) => ({ oneOf: [schema, { type: 'null' }] });
const feedEnum = { type: 'string', enum: ['landscape', 'vertical'] };

export function obsLocalPaths(c: { errors: object }): Record<string, unknown> {
  const { errors } = c;
  const id = { name: 'id', in: 'path', required: true, schema: str };
  return {
    '/obs/local/media': {
      get: {
        summary: 'CTD OBS on the server: its feed URLs (loopback RTSP) and output URLs (loopback SRT) (v1.23, Relay Pro)',
        operationId: 'getObsLocalMedia',
        tags: ['obs'],
        description: `Needs \`ingest:read\`, and a loopback peer that did not come through the tunnel (anything else gets 404, like an unknown path). For the CTD OBS running inside this Relay Pro: \`feeds\` are what it reads (guest feeds of the profile, and the profile inputs it doesn't feed itself) as \`rtsp://${OBS_LOCAL_READER_USER}:<password>@127.0.0.1:<port>/<path>\` (TCP, read only, that path only); \`outputs\` are where it publishes its landscape and vertical canvases, \`srt://127.0.0.1:<port>?streamid=publish:<path>:key=<its own key>&latency=${OBS_LOCAL_SRT_LATENCY_MS * 1000}[&passphrase=…]\`, only for inputs an admin marked as fed by it. Secrets: no-store. Fetch again when \`revision\` changes.`,
        parameters: [{ name: 'profile', in: 'query', required: false, description: "A profile id (default: the token's profile, else the default profile).", schema: str }],
        responses: {
          '200': { description: 'The media URLs', content: json(ref('ObsLocalMedia')) },
          '404': problem('Not a loopback peer, or CTD OBS on this server is switched off (`not_found`); or no such profile (`unknown_profile`)'),
          ...errors,
        },
      },
    },
    '/profiles/{id}/obs/local': {
      get: {
        summary: 'Which inputs CTD OBS (server) feeds, and whether it publishes now (v1.23, Relay Pro)',
        operationId: 'getObsLocalInputs',
        tags: ['obs'],
        description: 'Needs `status:read`. No secrets. `fedBy: "ctd-obs-server"` on an input an admin marked; `publishing` while the local OBS is let in on it with its own key.',
        parameters: [id],
        responses: {
          '200': { description: 'The inputs', content: json(ref('ObsLocalInputs')) },
          '404': problem('CTD OBS on this server is switched off (`not_found`), or no such profile (`unknown_profile`)'),
          ...errors,
        },
      },
      put: {
        summary: 'Mark or unmark inputs as fed by CTD OBS (server) (v1.23, Relay Pro)',
        operationId: 'putObsLocalInputs',
        tags: ['obs'],
        description: 'Needs `system:admin` on a token for every profile. Body `{ landscape?, vertical? }` (booleans). Unmarking an input the local OBS is publishing into disconnects it. Audited (`obs_local.inputs`).',
        parameters: [id],
        requestBody: { required: true, content: json({ type: 'object', additionalProperties: false, properties: { landscape: bool, vertical: bool } }) },
        responses: {
          '200': { description: 'The inputs now', content: json(ref('ObsLocalInputs')) },
          '400': problem('Bad body (`invalid`)'),
          '409': problem('An input was to be marked while the profile is live (`session_live`)'),
          '404': problem('CTD OBS on this server is switched off (`not_found`), or no such profile (`unknown_profile`)'),
          ...errors,
        },
      },
    },
  };
}

export function obsLocalSchemas(): Record<string, unknown> {
  const input = {
    type: 'object',
    required: ['feed', 'fedBy', 'publishing', 'since'],
    properties: { feed: feedEnum, fedBy: nullable({ type: 'string', enum: ['ctd-obs-server'] }), publishing: bool, since: nullable({ type: 'string', format: 'date-time' }) },
  };
  return {
    ObsLocalInputs: {
      type: 'object',
      required: ['profileId', 'inputs'],
      properties: { profileId: str, inputs: { type: 'object', required: ['landscape', 'vertical'], properties: { landscape: input, vertical: input } } },
    },
    ObsLocalMedia: {
      type: 'object',
      required: ['profileId', 'revision', 'rtsp', 'srt', 'feeds', 'outputs'],
      properties: {
        profileId: str,
        revision: str,
        rtsp: { type: 'object', properties: { enabled: bool, port: nullable({ type: 'integer' }), reason: nullable(str) } },
        srt: { type: 'object', properties: { enabled: bool, port: nullable({ type: 'integer' }), encrypted: bool, latencyMs: { type: 'integer' }, reason: nullable(str) } },
        feeds: {
          type: 'array',
          items: {
            type: 'object',
            required: ['kind', 'feed', 'slot', 'name', 'path', 'online', 'url'],
            properties: { kind: { type: 'string', enum: ['feed', 'guest'] }, feed: nullable(feedEnum), slot: nullable(str), name: str, path: str, online: bool, url: { ...nullable(str), description: 'rtsp://… (secret)' } },
          },
        },
        outputs: {
          type: 'object',
          properties: Object.fromEntries(
            ['landscape', 'vertical'].map((f) => [
              f,
              { type: 'object', required: ['feed', 'path', 'marked', 'publishing', 'url'], properties: { feed: feedEnum, path: str, marked: bool, publishing: bool, url: { ...nullable(str), description: 'srt://127.0.0.1:… (secret)' } } },
            ]),
          ),
        },
      },
    },
  };
}
