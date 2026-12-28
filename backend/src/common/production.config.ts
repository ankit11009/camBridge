export function validateConfig(env: Record<string, string>) {
  if (env.NODE_ENV !== 'production') return env;
  const maximum = Number(env.MAX_STREAMS ?? 8);
  if (!Number.isSafeInteger(maximum) || maximum < 1)
    throw new Error('MAX_STREAMS must be a positive integer');
  const names = ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'CRYPTO_KEY'];
  if (env.PUBLIC_DEMO === '1') {
    if (env.CAMERA_HOSTS?.trim() || env.WEBCAM_RELAY_ENABLED === '1')
      throw new Error('Open registration requires a demo without real cameras');
    if (env.REGISTRATION_CODE)
      throw new Error('Clear REGISTRATION_CODE in the public demo container');
  } else {
    names.push('REGISTRATION_CODE');
  }
  for (const name of names) {
    const value = env[name];
    if (
      !value ||
      value.trim().length < 32 ||
      /^(replace_|default_|32_byte_random|changeme)/i.test(value)
    )
      throw new Error(
        'Set a random, private value of at least 32 characters for ' + name,
      );
  }
  if (new Set(names.map((name) => env[name])).size !== names.length)
    throw new Error('Production secrets must be different');
  if (!env.DATABASE_URL || env.DATABASE_URL.includes(':changeme@'))
    throw new Error('Configure production database credentials');
  if (
    !env.CORS_ORIGIN ||
    env.CORS_ORIGIN.split(',').some((s) => {
      const url = new URL(s.trim());
      return url.protocol !== 'https:' || url.origin !== s.trim();
    })
  )
    throw new Error('CORS_ORIGIN must contain HTTPS origins only');
  return env;
}
