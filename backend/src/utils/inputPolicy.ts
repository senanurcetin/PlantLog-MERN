export class InvalidPayloadError extends Error {
    readonly statusCode = 400;
    constructor(message: string) {
        super(message);
        this.name = 'InvalidPayloadError';
    }
}
const asRecord = (input: unknown): Record<string, unknown> => {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new InvalidPayloadError('Expected a JSON object');
    }
    return input as Record<string, unknown>;
};
const pickAllowed = (input: unknown, allowed: readonly string[]): Record<string, unknown> => {
    const body = asRecord(input);
    const keys = Object.keys(body);
    if (keys.length === 0) throw new InvalidPayloadError('At least one field is required');
    const invalid = keys.filter(key => !allowed.includes(key) || key.startsWith('$') || key.includes('.'));
    if (invalid.length > 0) throw new InvalidPayloadError('Unsupported fields: ' + invalid.join(', '));
    return Object.fromEntries(keys.map(key => [key, body[key]]));
};
const assetFields = ['name', 'serialNumber', 'category', 'status', 'location', 'purchaseDate'] as const;
const logFields = ['type', 'title', 'description', 'status', 'metrics'] as const;
const metricFields = ['temperature', 'pressure', 'hoursOperated'] as const;
const assetLimits: Record<string, number> = { name: 120, serialNumber: 100, location: 160 };
const assetCategories: readonly string[] = ['machinery', 'vehicle', 'equipment', 'other'] as const;
const assetStatuses = ['operational', 'maintenance', 'decommissioned'];
const logTypes: readonly string[] = ['operation', 'maintenance', 'incident', 'inspection'] as const;
const logStatuses = ['open', 'acknowledged', 'in_progress', 'resolved'];

const parseCalendarDate = (value: unknown): Date => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new InvalidPayloadError('purchaseDate must be an ISO calendar date (YYYY-MM-DD)');
    }
    const date = new Date(value + 'T00:00:00.000Z');
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
        throw new InvalidPayloadError('Invalid calendar date');
    }
    return date;
};

/** Validate untrusted update types before Mongoose casts or saves them. */
export const pickAssetUpdate = (body: unknown): Record<string, unknown> => {
    const fields = pickAllowed(body, assetFields);
    for (const [key, limit] of Object.entries(assetLimits)) {
        if (fields[key] !== undefined) {
            const value = fields[key];
            if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) {
                throw new InvalidPayloadError(key + ' must be non-empty text of at most ' + limit + ' characters');
            }
            fields[key] = value.trim();
        }
    }
    if (fields.category !== undefined &&
        (typeof fields.category !== 'string' || !assetCategories.includes(fields.category))) {
        throw new InvalidPayloadError('Unsupported asset category');
    }
    if (fields.status !== undefined &&
        (typeof fields.status !== 'string' || !assetStatuses.includes(fields.status))) {
        throw new InvalidPayloadError('Unsupported asset status');
    }
    if (fields.purchaseDate !== undefined) fields.purchaseDate = parseCalendarDate(fields.purchaseDate);
    return fields;
};

export const pickLogUpdate = (body: unknown): Record<string, unknown> => {
    const fields = pickAllowed(body, logFields);
    if (fields.type !== undefined &&
        (typeof fields.type !== 'string' || !logTypes.includes(fields.type))) {
        throw new InvalidPayloadError('Unsupported log type');
    }
    if (fields.status !== undefined &&
        (typeof fields.status !== 'string' || !logStatuses.includes(fields.status))) {
        throw new InvalidPayloadError('Unsupported log status');
    }
    for (const [key, limit] of [['title', 200], ['description', 10000]] as const) {
        if (fields[key] !== undefined) {
            const value = fields[key];
            if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) {
                throw new InvalidPayloadError(key + ' must be non-empty text of at most ' + limit + ' characters');
            }
            fields[key] = value.trim();
        }
    }
    if (fields.metrics !== undefined) {
        const metrics = asRecord(fields.metrics);
        for (const [key, value] of Object.entries(metrics)) {
            if (!metricFields.includes(key as typeof metricFields[number])) {
                throw new InvalidPayloadError('Unsupported metric: ' + key);
            }
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                throw new InvalidPayloadError('Metric values must be finite numbers');
            }
        }
    }
    return fields;
};

/** Reject query selector objects and normalize case before calling MongoDB. */
export const sanitizeLogin = (input: unknown) => {
    const body = asRecord(input);
    if (typeof body.email !== 'string' || typeof body.password !== 'string') {
        throw new InvalidPayloadError('Email and password must be strings');
    }
    const email = body.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
        throw new InvalidPayloadError('A valid email is required');
    }
    if (!body.password || body.password.length > 1024) {
        throw new InvalidPayloadError('Invalid password length');
    }
    return { email, password: body.password };
};

export const sanitizeRegistration = (input: unknown) => {
    const body = pickAllowed(input, ['name', 'email', 'password', 'role']);
    if (body.role !== undefined && body.role !== 'operator') {
        throw new InvalidPayloadError('Privileged roles cannot be self-assigned');
    }
    if (typeof body.name !== 'string' ||
        body.name.trim().length < 2 || body.name.trim().length > 100) {
        throw new InvalidPayloadError('Name must contain between 2 and 100 characters');
    }
    // Reuse the login email policy so a successfully registered account
    // cannot later be rejected by the login validator.
    const { email, password } = sanitizeLogin({
        email: body.email, password: body.password,
    });
    // bcrypt hashes only the first 72 UTF-8 bytes. Reject oversized values
    // rather than silently creating equivalent/truncated credentials.
    if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
        throw new InvalidPayloadError('Password must be at least 12 characters and at most 72 UTF-8 bytes');
    }
    return { name: body.name.trim(), email, password, role: 'operator' as const };
};

/**
 * A new operational record accepts only declared user-editable fields.
 * Server-owned author, asset reference, status history, and lifecycle times
 * must never be accepted from the request body.
 */
// Literal types for validated values, so they satisfy Mongoose 9's typed model fields.
type LogType = 'operation' | 'maintenance' | 'incident' | 'inspection';
type AssetCategory = 'machinery' | 'vehicle' | 'equipment' | 'other';
type LogMetrics = { temperature?: number; pressure?: number; hoursOperated?: number };
const isLogType = (value: string): value is LogType => logTypes.includes(value);
const isAssetCategory = (value: unknown): value is AssetCategory =>
    typeof value === 'string' && assetCategories.includes(value);

export const sanitizeLogCreation = (input: unknown) => {
    const fields = pickAllowed(input, ['assetId', 'type', 'title', 'description', 'status', 'metrics']);
    const requiredText = (key: 'assetId' | 'type' | 'title' | 'description'): string => {
        const value = fields[key];
        if (typeof value !== 'string' || !value.trim()) {
            throw new InvalidPayloadError(key + ' must be a non-empty string');
        }
        return value.trim();
    };
    const assetId = requiredText('assetId');
    const type = requiredText('type');
    if (!isLogType(type)) {
        throw new InvalidPayloadError('Unsupported log type');
    }
    const title = requiredText('title');
    const description = requiredText('description');
    if (title.length > 200 || description.length > 10000) {
        throw new InvalidPayloadError('Log title or description exceeds supported length');
    }
    if (fields.status !== undefined && fields.status !== 'open') {
        throw new InvalidPayloadError('A new log entry must start in open status');
    }
    const metrics = fields.metrics === undefined
        // pickLogUpdate has checked every key and that each value is a finite number.
        ? undefined : pickLogUpdate({ metrics: fields.metrics }).metrics as LogMetrics;
    return { assetId, type, title, description, metrics };
};

/** Validate the untrusted asset creation body before any database access. */
export const sanitizeAssetCreation = (input: unknown) => {
    const fields = pickAllowed(input, [
        'name', 'serialNumber', 'category', 'location', 'purchaseDate', 'status',
    ]);
    const required = (field: 'name' | 'serialNumber' | 'location', limit: number) => {
        const value = fields[field];
        if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > limit) {
            throw new InvalidPayloadError(field + ' must be a non-empty string of at most ' + limit + ' characters');
        }
        return value.trim();
    };
    const name = required('name', 120);
    const serialNumber = required('serialNumber', 100);
    const location = required('location', 160);
    const category = fields.category;
    if (!isAssetCategory(category)) {
        throw new InvalidPayloadError('Unsupported asset category');
    }
    // Only a supervisor/admin can subsequently change a new asset's status.
    if (fields.status !== undefined && fields.status !== 'operational') {
        throw new InvalidPayloadError('New assets must start in operational status');
    }
    const purchaseDate = fields.purchaseDate === undefined
        ? undefined : parseCalendarDate(fields.purchaseDate);
    return { name, serialNumber, location, category, status: 'operational' as const, purchaseDate };
};
