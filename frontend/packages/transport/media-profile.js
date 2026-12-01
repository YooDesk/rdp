import {mediaProfile as v1Profile} from './media-wire.js';

// Explicit product selection; never infer a wire version from incoming bytes.
export function mediaProfile(name = 'legacy200') {
  if (name === 'dependency2') return {version:2, request:'+media2', suffix:'', ttlMs:200, criticalTtlMs:null, waitMs:0};
  if (name === 'dependency2-expiry2000') return {version:2, request:'+media2.expiry2000',
    suffix:'.expiry2000', ttlMs:200, criticalTtlMs:2000, waitMs:0};
  return {...v1Profile(name), version:1};
}
