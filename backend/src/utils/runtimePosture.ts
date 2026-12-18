/**
 * PlantLog is a pre-production engineering prototype. A local API process
 * binds only to loopback by default. Docker may explicitly bind to its
 * internal network only when Compose also restricts host published ports.
 *
 * NODE_ENV=production selects Node runtime optimizations; it does not grant
 * deployment approval or change this network posture.
 */
/** Managed hosts whose own edge terminates TLS in front of the container. */
export const supportedManagedPlatforms = ['render'] as const;

export const resolveApiBindHost = (
    configured: string | undefined = process.env.API_BIND_HOST,
    containerOptIn: string | undefined = process.env.PLANTLOG_INTERNAL_CONTAINER_NETWORK,
    managedPlatform: string | undefined = process.env.PLANTLOG_MANAGED_PLATFORM,
    environment: string | undefined = process.env.NODE_ENV,
): string => {
    const host = configured || '127.0.0.1';
    if (host === 'localhost') return '127.0.0.1';
    if (host === '127.0.0.1' || host === '::1') return host;
    if (host === '0.0.0.0' && containerOptIn === 'true') return host;
    // A managed platform (the public demo on Render) routes traffic to the
    // container through its own HTTPS edge, so the container must listen on
    // all interfaces. This is an explicit, production-only opt-in.
    if (host === '0.0.0.0' && managedPlatform !== undefined &&
        (supportedManagedPlatforms as readonly string[]).includes(managedPlatform) &&
        environment === 'production') {
        return host;
    }
    throw new Error(
        'External API bind prohibited for pre-production demo; ' +
        'only loopback, explicit private-container networking or a supported ' +
        'managed platform in production is allowed',
    );
};
