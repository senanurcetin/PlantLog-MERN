import { Response, NextFunction } from 'express';
import LogEntry from '../models/LogEntry';
import Asset from '../models/Asset';
import { summarizeEquipmentCases } from '../utils/equipmentCases';
import { AuthRequest } from '../middlewares/authMiddleware';
import { InvalidPayloadError } from '../utils/inputPolicy';
import { summarizeMaintenance } from '../utils/maintenanceAnalytics';

// GET /api/analytics/maintenance?days=30
// Authenticated cohort statistics. Uses report-to-resolution time, never MTTR/MTBF.
export const getMaintenanceSummary = async (
    req: AuthRequest, res: Response, next: NextFunction,
): Promise<void> => {
    try {
        const raw = req.query.days;
        const days = raw === undefined ? 30 : (
            typeof raw === 'string' && /^(?:[1-9]\d{0,2})$/.test(raw) ? Number(raw) : NaN
        );
        if (!Number.isInteger(days) || days < 1 || days > 365) {
            throw new InvalidPayloadError('days must be an integer from 1 through 365');
        }
        const now = new Date();
        const from = new Date(now.getTime() - days * 86400000);
        const records = await LogEntry.find({
            type: { $in: ['incident', 'maintenance'] },
            createdAt: { $gte: from, $lte: now },
        }).select('type status createdAt reportedAt resolvedAt statusHistory').lean();
        res.status(200).json(summarizeMaintenance(records, days, now));
    } catch (error) {
        next(error);
    }
};

// GET /api/analytics/equipment?days=30
// Authenticated work-queue counts, NOT a predictive failure/risk score.
export const getEquipmentCases = async (
    req: AuthRequest, res: Response, next: NextFunction,
): Promise<void> => {
    try {
        const raw = req.query.days;
        const days = raw === undefined ? 30 : (
            typeof raw === 'string' && /^(?:[1-9]\d{0,2})$/.test(raw) ? Number(raw) : NaN
        );
        if (!Number.isInteger(days) || days < 1 || days > 365) {
            throw new InvalidPayloadError('days must be an integer from 1 through 365');
        }
        const now = new Date();
        const from = new Date(now.getTime() - days * 86400000);
        // `as const` keeps the literal values that Mongoose 9's typed filters require.
        const openFilter = {
            type: { $in: ['incident', 'maintenance'] },
            status: { $ne: 'resolved' },
        } as const;
        // Show unresolved work outside this period without changing the
        // creation-date cohort represented in the equipment ranking.
        const [cases, olderOpenCases, undatedOpenCases, futureDatedOpenCases] = await Promise.all([
            LogEntry.find({ ...openFilter, createdAt: { $gte: from, $lte: now } })
                .select('asset type status createdAt').lean(),
            LogEntry.countDocuments({ ...openFilter, createdAt: { $lt: from } }),
            LogEntry.countDocuments({ ...openFilter, createdAt: null }),
            LogEntry.countDocuments({ ...openFilter, createdAt: { $gt: now } }),
        ]);
        const ids = [...new Set(cases.map(row => row.asset?.toString()).filter(
            (id): id is string => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id),
        ))];
        const assets = ids.length
            ? await Asset.find({ _id: { $in: ids } }).select('name serialNumber status').lean()
            : [];
        const descriptors = assets.map(asset => ({
            _id: String(asset._id), name: asset.name,
            serialNumber: asset.serialNumber, status: asset.status,
        }));
        res.status(200).json({
            ...summarizeEquipmentCases(cases, descriptors, days, now),
            olderOpenCases,
            undatedOpenCases,
            futureDatedOpenCases,
        });
    } catch (error) {
        next(error);
    }
};
