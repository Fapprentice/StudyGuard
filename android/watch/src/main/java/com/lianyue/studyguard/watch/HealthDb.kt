package com.lianyue.studyguard.watch

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

class HealthDb(context: Context) : SQLiteOpenHelper(context, "watch-health.db", null, 1) {

    data class Row(val batchId: String, val capturedAt: Long, val payload: String)

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE snapshots (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              batch_id TEXT NOT NULL UNIQUE,
              captured_at INTEGER NOT NULL,
              payload TEXT NOT NULL,
              sent INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX snapshots_pending ON snapshots(sent, id)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {}

    enum class Stored { INSERTED, ALREADY_PENDING, ALREADY_SENT, CONFLICT, FAILED }

    fun insert(row: Row): Stored {
        val values = ContentValues().apply {
            put("batch_id", row.batchId)
            put("captured_at", row.capturedAt)
            put("payload", row.payload)
            put("sent", 0)
        }
        val db = writableDatabase
        val id = db.insertWithOnConflict("snapshots", null, values, SQLiteDatabase.CONFLICT_IGNORE)
        if (id > 0L) return Stored.INSERTED
        // IGNORE does not prove that a matching batch was persisted. Never replace
        // an older row or reset its sent flag merely because its ID collided.
        return db.query("snapshots", arrayOf("batch_id", "captured_at", "payload", "sent"),
            "batch_id = ?", arrayOf(row.batchId), null, null, null, "1").use { cursor ->
            if (!cursor.moveToFirst()) return@use Stored.FAILED
            val existing = Row(cursor.getString(0), cursor.getLong(1), cursor.getString(2))
            resolveExisting(row, existing, cursor.getInt(3))
        }
    }


    fun pending(limit: Int = 30): List<Row> {
        val out = mutableListOf<Row>()
        readableDatabase.query(
            "snapshots",
            arrayOf("batch_id", "captured_at", "payload"),
            "sent = 0",
            null,
            null,
            null,
            "id ASC",
            limit.toString(),
        ).use { c ->
            while (c.moveToNext()) {
                out.add(Row(c.getString(0), c.getLong(1), c.getString(2)))
            }
        }
        return out
    }

    fun markSent(row: Row): Boolean =
        writableDatabase.update("snapshots", ContentValues().apply { put("sent", 1) },
            "batch_id = ? AND captured_at = ? AND payload = ? AND sent = 0",
            arrayOf(row.batchId, row.capturedAt.toString(), row.payload)) == 1


    fun latest(): Row? {
        readableDatabase.query(
            "snapshots",
            arrayOf("batch_id", "captured_at", "payload"),
            null,
            null,
            null,
            null,
            "id DESC",
            "1",
        ).use { c ->
            return if (c.moveToFirst()) Row(c.getString(0), c.getLong(1), c.getString(2)) else null
        }
    }

    internal fun latestDisplayHours(report: (WatchDisplayCache.Issue) -> Unit): Double? {
        readableDatabase.query(
            "snapshots",
            arrayOf("payload"),
            "payload LIKE ?",
            arrayOf("%\"sleep\"%"),
            null,
            null,
            "id DESC",
            "30",
        ).use { c ->
            while (c.moveToNext()) {
                WatchDisplayCache.historyHours(c.getString(0), report)?.let { return it }
            }
        }
        return null
    }

    fun prune(days: Int = 14) {
        val cutoff = System.currentTimeMillis() - days * 86400000L
        writableDatabase.execSQL("DELETE FROM snapshots WHERE captured_at < ? AND sent = 1", arrayOf(cutoff))
    }
}

internal fun resolveExisting(expected: HealthDb.Row, existing: HealthDb.Row, sent: Int): HealthDb.Stored = when {
    expected != existing -> HealthDb.Stored.CONFLICT
    sent == 0 -> HealthDb.Stored.ALREADY_PENDING
    sent == 1 -> HealthDb.Stored.ALREADY_SENT
    else -> HealthDb.Stored.FAILED
}
