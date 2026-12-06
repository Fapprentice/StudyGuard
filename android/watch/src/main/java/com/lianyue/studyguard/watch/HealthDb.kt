package com.lianyue.studyguard.watch

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject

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

    fun insert(batchId: String, capturedAt: Long, payload: String): Boolean {
        val values = ContentValues().apply {
            put("batch_id", batchId)
            put("captured_at", capturedAt)
            put("payload", payload)
            put("sent", 0)
        }
        return writableDatabase.insertWithOnConflict(
            "snapshots", null, values, SQLiteDatabase.CONFLICT_IGNORE
        ) != -1L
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

    fun markSent(batchId: String) {
        writableDatabase.execSQL("UPDATE snapshots SET sent = 1 WHERE batch_id = ?", arrayOf(batchId))
    }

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

    fun latestPayloadWithSleep(): String? {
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
                val payload = c.getString(0)
                try {
                    val sleep = JSONObject(payload).optJSONObject("metrics")?.optJSONObject("sleep")
                    if (sleep != null && sleep.optDouble("hours", 0.0) >= 0.1) return payload
                } catch (_: Exception) {
                }
            }
        }
        return null
    }

    fun prune(days: Int = 14) {
        val cutoff = System.currentTimeMillis() - days * 86400000L
        writableDatabase.execSQL("DELETE FROM snapshots WHERE captured_at < ? AND sent = 1", arrayOf(cutoff))
    }
}
