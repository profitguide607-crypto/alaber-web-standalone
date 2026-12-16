import { BadRequestException } from '@nestjs/common';

export function accountingDateRange(from: string, to: string) {
  const valid = (value: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) && (() => {
      const [year, month, day] = value.split('-').map(Number);
      const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth[month - 1];
    })();
  if (!valid(from) || !valid(to) || from > to) {
    throw new BadRequestException('Valid ISO date range is required');
  }
  return { from, to };
}

export function accountingPage(limit: number, offset: number) {
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 200 ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > 1000000
  ) {
    throw new BadRequestException('Invalid pagination');
  }
  return { limit, offset };
}

export function accountingTransaction<T>(
  database: { exec: (statement: string) => unknown },
  operation: () => T,
): T {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
