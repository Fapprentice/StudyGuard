package com.lianyue.studyguard.mobile

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

data class UsageRow(
    val day: String,
    val pkg: String,
    val label: String,
    val seconds: Long,
    val launches: Int,
)

data class OutBatch(
    val id: String,
    val payload: String,
    val attempts: Int,
)

class UsageDb(context: Context) : SQLiteOpenHelper(context, "usage.db", null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE usage (
                day TEXT NOT NULL,
                package TEXT NOT NULL,
                label TEXT NOT NULL DEFAULT '',
                seconds INTEGER NOT NULL DEFAULT 0,
                launches INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (day, package)
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE outbox (
                id TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                sent_at INTEGER NOT NULL DEFAULT 0,
                error TEXT NOT NULL DEFAULT ''
            )
            """.trimIndent()
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        db.execSQL("DROP TABLE IF EXISTS usage")
        db.execSQL("DROP TABLE IF EXISTS outbox")
        onCreate(db)
    }

    @Synchronized
    fun addUsage(entries: Map<String, Long>, launches: Map<String, Int>, labels: Map<String, String>) {
        if (entries.isEmpty() && launches.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            val keys = (entries.keys + launches.keys).toSet()
            for (key in keys) {
                val parts = key.split('|', limit = 2)
                if (parts.size != 2) continue
                val day = parts[0]
                val pkg = parts[1]
                val sec = (entries[key] ?: 0L)
                val count = (launches[key] ?: 0)
                if (sec <= 0 && count <= 0) continue
                val cv = ContentValues()
                cv.put("day", day)
                cv.put("package", pkg)
                cv.put("label", labels[pkg] ?: pkg)
                cv.put("seconds", sec)
                cv.put("launches", count)
                val cursor = db.rawQuery(
                    "SELECT seconds, launches FROM usage WHERE day=? AND package=?",
                    arrayOf(day, pkg)
                )
                val exists = cursor.moveToFirst()
                if (exists) {
                    val oldSec = cursor.getLong(0)
                    val oldCount = cursor.getInt(1)
                    val upd = ContentValues()
                    upd.put("seconds", oldSec + sec)
                    upd.put("launches", oldCount + count)
                    upd.put("label", labels[pkg] ?: pkg)
                    db.update("usage", upd, "day=? AND package=?", arrayOf(day, pkg))
                } else {
                    db.insert("usage", null, cv)
                }
                cursor.close()
            }
            val cutoff = System.currentTimeMillis() - 60L * 86400000L
            val cal = java.util.Calendar.getInstance()
            cal.timeInMillis = cutoff
            val cutoffDay = String.format(
                java.util.Locale.US, "%04d-%02d-%02d",
                cal.get(java.util.Calendar.YEAR),
                cal.get(java.util.Calendar.MONTH) + 1,
                cal.get(java.util.Calendar.DAY_OF_MONTH)
            )
            db.delete("usage", "day < ?", arrayOf(cutoffDay))
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun getRows(days: List<String>): List<UsageRow> {
        if (days.isEmpty()) return emptyList()
        val out = mutableListOf<UsageRow>()
        val placeholders = days.joinToString(",") { "?" }
        readableDatabase.rawQuery(
            "SELECT day, package, label, seconds, launches FROM usage WHERE day IN ($placeholders)",
            days.toTypedArray()
        ).use { c ->
            while (c.moveToNext()) {
                out += UsageRow(c.getString(0), c.getString(1), c.getString(2), c.getLong(3), c.getInt(4))
            }
        }
        return out
    }

    @Synchronized
    fun enqueueBatch(id: String, payload: String) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("outbox", "sent_at = 0", emptyArray<String>())
            val cv = ContentValues()
            cv.put("id", id)
            cv.put("payload", payload)
            cv.put("created_at", System.currentTimeMillis())
            cv.put("attempts", 0)
            db.insert("outbox", null, cv)
            db.delete("outbox", "sent_at > 0 AND sent_at < ?", arrayOf((System.currentTimeMillis() - 7L * 86400000L).toString()))
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun pendingBatch(): OutBatch? {
        readableDatabase.rawQuery(
            "SELECT id, payload, attempts FROM outbox WHERE sent_at=0 ORDER BY created_at ASC LIMIT 1",
            emptyArray<String>()
        ).use { c ->
            if (c.moveToFirst()) return OutBatch(c.getString(0), c.getString(1), c.getInt(2))
        }
        return null
    }

    @Synchronized
    fun markSent(id: String) {
        val cv = ContentValues()
        cv.put("sent_at", System.currentTimeMillis())
        writableDatabase.update("outbox", cv, "id=?", arrayOf(id))
    }

    @Synchronized
    fun markFailed(id: String, error: String) {
        writableDatabase.execSQL(
            "UPDATE outbox SET attempts=attempts+1, error=? WHERE id=?",
            arrayOf(error.take(300), id)
        )
    }
}
