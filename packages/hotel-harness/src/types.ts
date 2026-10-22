export type PaymentKind = 'cash' | 'points' | 'cash_points';
export interface StaySelection {
    checkIn?: string;
    checkOut?: string;
    arrivalFrom?: string;
    arrivalThrough?: string;
    nights?: number;
    weekdaysOnly?: boolean;
}
