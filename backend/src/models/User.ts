import mongoose, { Schema, Document } from 'mongoose';

export interface IUser extends Document {
    /** String form of _id. Mongoose 9 still adds this virtual but no longer types it on Document. */
    id: string;
    name: string;
    email: string;
    password?: string;
    role: 'admin' | 'operator' | 'supervisor';
    isActive: boolean;
    /** Invalidates every older bearer token when incremented atomically. */
    tokenVersion: number;
    createdAt: Date;
    updatedAt: Date;
}

const UserSchema: Schema = new Schema(
    {
        name: {
            type: String,
            required: [true, 'Please add a name'],
            trim: true,
        },
        email: {
            type: String,
            required: [true, 'Please add an email'],
            unique: true,
            trim: true,
            lowercase: true,
            // Mirror sanitizeLogin(): do not accept registration and then
            // silently fail Mongo validation for modern long-TLD emails.
            maxlength: [254, 'Email must not exceed 254 characters'],
            match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Please add a valid email'],
        },
        password: {
            type: String,
            required: [true, 'Please add a password'],
            minlength: [6, 'Password must be at least 6 characters'],
            select: false, // Prevents returning password in queries by default
        },
        role: {
            type: String,
            enum: ['admin', 'operator', 'supervisor'],
            default: 'operator',
        },
        isActive: {
            type: Boolean,
            default: true,
        },
        tokenVersion: {
            type: Number,
            default: 0,
            min: 0,
            select: true,
        },
    },
    {
        timestamps: true,
    }
);

export default mongoose.model<IUser>('User', UserSchema);
