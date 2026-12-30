// Settings come from environment variables, so no secret is ever stored in the code.
const production = process.env.NODE_ENV === 'production';

// In production a missing setting stops the service at start-up with a clear message.
// On a laptop we fall back to a safe default so the service runs without Azure.
function setting(name, devDefault) {
  const value = process.env[name];
  if (value) return value;
  if (production) throw new Error('Missing required setting: ' + name);
  return devDefault;
}

module.exports = { production, setting };
