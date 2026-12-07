import { fromDatabase } from 'src/dialects/mysql/introspect';
import type { DB } from 'src/utils';
import { expect, test } from 'vitest';

const createMockDb = (onChecksQuery: () => Promise<unknown[]>): DB => ({
	query: async <T>(sql: string): Promise<T[]> => {
		if (sql.includes('FROM INFORMATION_SCHEMA.TABLES')) {
			return [
				{
					TABLE_NAME: 'users',
					TABLE_TYPE: 'BASE TABLE',
					CREATE_TIME: '2026-01-01 00:00:00',
				},
			] as T[];
		}
		if (sql.includes('FROM INFORMATION_SCHEMA.SCHEMATA')) {
			return [
				{
					DEFAULT_CHARACTER_SET_NAME: 'utf8mb4',
					DEFAULT_COLLATION_NAME: 'utf8mb4_unicode_ci',
				},
			] as T[];
		}
		if (sql.includes('INFORMATION_SCHEMA.CHECK_CONSTRAINTS')) {
			return (await onChecksQuery()) as T[];
		}
		return [] as T[];
	},
});

test('fromDatabase skips check constraints when INFORMATION_SCHEMA.CHECK_CONSTRAINTS does not exist (ER_NO_SUCH_TABLE)', async () => {
	const db = createMockDb(async () => {
		const err = new Error("Table 'INFORMATION_SCHEMA.CHECK_CONSTRAINTS' doesn't exist") as Error & {
			code?: string;
			errno?: number;
		};
		err.code = 'ER_NO_SUCH_TABLE';
		err.errno = 1146;
		throw err;
	});

	const logged: Array<{ id: string; rows: Record<string, unknown>[]; error: Error | null }> = [];
	const schema = await fromDatabase(
		db,
		'test_db',
		() => true,
		() => {},
		(id, rows, error) => logged.push({ id, rows, error }),
	);

	expect(schema.tables).toEqual([{ entityType: 'tables', name: 'users' }]);
	expect(schema.checks).toEqual([]);
	expect(logged.find((entry) => entry.id === 'checks')).toEqual({
		id: 'checks',
		rows: [],
		error: null,
	});
});

test('fromDatabase skips check constraints when ER_NO_SUCH_TABLE or missing-table message is wrapped in cause', async () => {
	const dbWrapped = createMockDb(async () => {
		throw new Error('Failed query', {
			cause: { code: 'ER_NO_SUCH_TABLE', errno: 1146 },
		});
	});
	const schemaWrapped = await fromDatabase(dbWrapped, 'test_db', () => true);
	expect(schemaWrapped.checks).toEqual([]);

	const dbMessageOnly = createMockDb(async () => {
		throw new Error("Table 'INFORMATION_SCHEMA.CHECK_CONSTRAINTS' doesn't exist");
	});
	const schemaMessageOnly = await fromDatabase(dbMessageOnly, 'test_db', () => true);
	expect(schemaMessageOnly.checks).toEqual([]);
});

test('fromDatabase still throws unrelated errors from CHECK_CONSTRAINTS query', async () => {
	const accessDenied = new Error('Access denied for user') as Error & { code?: string; errno?: number };
	accessDenied.code = 'ER_ACCESS_DENIED_ERROR';
	accessDenied.errno = 1045;

	const db = createMockDb(async () => {
		throw accessDenied;
	});

	const logged: Array<{ id: string; rows: Record<string, unknown>[]; error: Error | null }> = [];
	await expect(
		fromDatabase(
			db,
			'test_db',
			() => true,
			() => {},
			(id, rows, error) => logged.push({ id, rows, error }),
		),
	).rejects.toThrow('Access denied for user');

	expect(logged.find((entry) => entry.id === 'checks')).toEqual({
		id: 'checks',
		rows: [],
		error: accessDenied,
	});
});

test('fromDatabase populates check constraints when CHECK_CONSTRAINTS query succeeds', async () => {
	const db = createMockDb(async () => [
		{
			TABLE_NAME: 'users',
			CONSTRAINT_NAME: 'age_positive',
			CHECK_CLAUSE: '(`age` > 0)',
		},
	]);

	const schema = await fromDatabase(db, 'test_db', () => true);
	expect(schema.checks).toEqual([
		{
			entityType: 'checks',
			table: 'users',
			name: 'age_positive',
			value: '(`age` > 0)',
		},
	]);
});
