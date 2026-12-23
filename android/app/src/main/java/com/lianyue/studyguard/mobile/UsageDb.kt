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

data class PendingAction(
    val id: String,
    val kind: String,
    val payload: String,
    val attempts: Int,
)

data class CachedFeynman(
    val artifactId: String,
    val title: String,
    val question: String,
)

data class LanUsageBatch(
    val batchId: String,
    val epoch: Int,
    val payload: String,
    val estimatedChargeSec: Long,
    val attempts: Int,
)

data class StudyCard(
    val artifactId: String,
    val title: String,
    val prompt: String,
    val notePreview: String,
    val modeHint: String,
    val stabilityDays: Double,
    val isDelayedCheck: Boolean,
)

class UsageDb(context: Context) : SQLiteOpenHelper(context, "usage.db", null, 4) {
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
        createV2Tables(db)
        createV3Tables(db)
        createV4Tables(db)
    }

    private fun createV2Tables(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS pending_actions (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                payload TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                error TEXT NOT NULL DEFAULT ''
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS feynman_cache (
                artifact_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                question TEXT NOT NULL,
                cached_at INTEGER NOT NULL
            )
            """.trimIndent()
        )
    }

    private fun createV3Tables(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS lan_usage_outbox (
                batch_id TEXT PRIMARY KEY,
                epoch INTEGER NOT NULL DEFAULT 0,
                payload TEXT NOT NULL,
                estimated_charge_sec INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                sent_at INTEGER NOT NULL DEFAULT 0,
                error TEXT NOT NULL DEFAULT ''
            )
            """.trimIndent()
        )
    }

    private fun createV4Tables(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS study_pack_cards (
                artifact_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                prompt TEXT NOT NULL,
                note_preview TEXT NOT NULL DEFAULT '',
                mode_hint TEXT NOT NULL DEFAULT '30s',
                stability_days REAL NOT NULL DEFAULT 2.0,
                is_delayed_check INTEGER NOT NULL DEFAULT 0,
                reviewed_today INTEGER NOT NULL DEFAULT 0,
                cached_at INTEGER NOT NULL
            )
            """.trimIndent()
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            createV2Tables(db)
        }
        if (oldVersion < 3) {
            createV3Tables(db)
        }
        if (oldVersion < 4) {
            createV4Tables(db)
        }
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
                    db.insertOrThrow("usage", null, cv)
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

    @Synchronized
    fun enqueuePendingAction(kind: String, payload: String, id: String = java.util.UUID.randomUUID().toString()): String {
        val db = writableDatabase
        val cv = ContentValues().apply {
            put("id", id)
            put("kind", kind)
            put("payload", payload)
            put("created_at", System.currentTimeMillis())
            put("attempts", 0)
            put("error", "")
        }
        db.insertWithOnConflict("pending_actions", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        // 控制本地队列上限，防止超大缓存占满存储
        db.execSQL(
            "DELETE FROM pending_actions WHERE id NOT IN (SELECT id FROM pending_actions ORDER BY created_at DESC LIMIT 40)"
        )
        return id
    }

    @Synchronized
    fun listPendingActions(limit: Int = 10): List<PendingAction> {
        val out = mutableListOf<PendingAction>()
        readableDatabase.rawQuery(
            "SELECT id, kind, payload, attempts FROM pending_actions WHERE attempts < 12 ORDER BY created_at ASC LIMIT ?",
            arrayOf(limit.toString())
        ).use { c ->
            while (c.moveToNext()) {
                out += PendingAction(c.getString(0), c.getString(1), c.getString(2), c.getInt(3))
            }
        }
        return out
    }

    @Synchronized
    fun removePendingAction(id: String) {
        writableDatabase.delete("pending_actions", "id=?", arrayOf(id))
    }

    @Synchronized
    fun markPendingActionFailed(id: String, error: String) {
        writableDatabase.execSQL(
            "UPDATE pending_actions SET attempts=attempts+1, error=? WHERE id=?",
            arrayOf(error.take(240), id)
        )
    }

    @Synchronized
    fun countPendingActions(): Int {
        readableDatabase.rawQuery("SELECT COUNT(*) FROM pending_actions WHERE attempts < 12", emptyArray()).use { c ->
            return if (c.moveToFirst()) c.getInt(0) else 0
        }
    }

    @Synchronized
    fun cacheFeynmanCandidate(artifactId: String, title: String, question: String) {
        if (question.isBlank()) return
        val key = artifactId.ifBlank { "cached_${question.hashCode()}" }
        val cv = ContentValues().apply {
            put("artifact_id", key)
            put("title", title.ifBlank { "碎片费曼复习" })
            put("question", question)
            put("cached_at", System.currentTimeMillis())
        }
        writableDatabase.insertWithOnConflict("feynman_cache", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        writableDatabase.execSQL(
            "DELETE FROM feynman_cache WHERE artifact_id NOT IN (SELECT artifact_id FROM feynman_cache ORDER BY cached_at DESC LIMIT 12)"
        )
    }

    @Synchronized
    fun getCachedFeynmanCandidate(): CachedFeynman? {
        readableDatabase.rawQuery(
            "SELECT artifact_id, title, question FROM feynman_cache ORDER BY cached_at DESC LIMIT 1",
            emptyArray()
        ).use { c ->
            if (c.moveToFirst()) {
                return CachedFeynman(c.getString(0), c.getString(1), c.getString(2))
            }
        }
        return null
    }

    @Synchronized
    fun enqueueLanUsageBatch(batchId: String, epoch: Int, payload: String, estimatedChargeSec: Long) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val now = System.currentTimeMillis()
            val cv = ContentValues().apply {
                put("batch_id", batchId)
                put("epoch", epoch)
                put("payload", payload)
                put("estimated_charge_sec", estimatedChargeSec.coerceAtLeast(0L))
                put("created_at", now)
                put("attempts", 0)
                put("sent_at", 0L)
                put("error", "")
            }
            db.insertOrThrow("lan_usage_outbox", null, cv)
            db.delete("lan_usage_outbox", "sent_at > 0 AND sent_at < ?", arrayOf((now - 7L * 86400000L).toString()))
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun listPendingLanUsageBatches(limit: Int = 20): List<LanUsageBatch> {
        val out = mutableListOf<LanUsageBatch>()
        readableDatabase.rawQuery(
            "SELECT batch_id, epoch, payload, estimated_charge_sec, attempts FROM lan_usage_outbox WHERE sent_at = 0 ORDER BY created_at ASC LIMIT ?",
            arrayOf(limit.toString())
        ).use { c ->
            while (c.moveToNext()) {
                out += LanUsageBatch(
                    batchId = c.getString(0),
                    epoch = c.getInt(1),
                    payload = c.getString(2),
                    estimatedChargeSec = c.getLong(3),
                    attempts = c.getInt(4),
                )
            }
        }
        return out
    }

    @Synchronized
    fun markLanUsageBatchSent(batchId: String) {
        val cv = ContentValues().apply {
            put("sent_at", System.currentTimeMillis())
            put("error", "")
        }
        writableDatabase.update("lan_usage_outbox", cv, "batch_id=?", arrayOf(batchId))
    }

    @Synchronized
    fun markLanUsageBatchFailed(batchId: String, error: String) {
        writableDatabase.execSQL(
            "UPDATE lan_usage_outbox SET attempts = attempts + 1, error = ? WHERE batch_id = ?",
            arrayOf(error.take(240), batchId)
        )
    }

    @Synchronized
    fun dropStaleLanUsageBatches(currentEpoch: Int): Int {
        if (currentEpoch <= 0) return 0
        return writableDatabase.delete(
            "lan_usage_outbox",
            "sent_at = 0 AND epoch > 0 AND epoch < ?",
            arrayOf(currentEpoch.toString())
        )
    }

    @Synchronized
    fun pendingLanUsageCount(): Int {
        readableDatabase.rawQuery("SELECT COUNT(*) FROM lan_usage_outbox WHERE sent_at = 0", emptyArray()).use { c ->
            return if (c.moveToFirst()) c.getInt(0) else 0
        }
    }

    @Synchronized
    fun pendingEstimatedChargeSec(): Long {
        readableDatabase.rawQuery("SELECT COALESCE(SUM(estimated_charge_sec), 0) FROM lan_usage_outbox WHERE sent_at = 0", emptyArray()).use { c ->
            return if (c.moveToFirst()) c.getLong(0) else 0L
        }
    }

    @Synchronized
    fun replaceStudyPackCards(cards: List<StudyCard>) {
        val db = writableDatabase
        val now = System.currentTimeMillis()
        db.beginTransaction()
        try {
            val reviewedIds = mutableSetOf<String>()
            db.rawQuery("SELECT artifact_id FROM study_pack_cards WHERE reviewed_today = 1 AND cached_at > ?", arrayOf((now - 18L * 3600000L).toString())).use { c ->
                while (c.moveToNext()) reviewedIds += c.getString(0)
            }
            db.delete("study_pack_cards", null, null)
            for (card in cards) {
                if (card.artifactId.isBlank()) continue
                val cv = ContentValues().apply {
                    put("artifact_id", card.artifactId)
                    put("title", card.title.ifBlank { "知识点" })
                    put("prompt", card.prompt)
                    put("note_preview", card.notePreview)
                    put("mode_hint", card.modeHint)
                    put("stability_days", card.stabilityDays)
                    put("is_delayed_check", if (card.isDelayedCheck) 1 else 0)
                    put("reviewed_today", if (reviewedIds.contains(card.artifactId)) 1 else 0)
                    put("cached_at", now)
                }
                db.insertWithOnConflict("study_pack_cards", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun listDueStudyCards(limit: Int = 20, modeFilter: String = ""): List<StudyCard> {
        val out = mutableListOf<StudyCard>()
        val sql = if (modeFilter.isNotBlank()) {
            "SELECT artifact_id, title, prompt, note_preview, mode_hint, stability_days, is_delayed_check FROM study_pack_cards WHERE reviewed_today = 0 AND mode_hint = ? ORDER BY is_delayed_check DESC, stability_days ASC LIMIT ?"
        } else {
            "SELECT artifact_id, title, prompt, note_preview, mode_hint, stability_days, is_delayed_check FROM study_pack_cards WHERE reviewed_today = 0 ORDER BY is_delayed_check DESC, stability_days ASC LIMIT ?"
        }
        val args = if (modeFilter.isNotBlank()) arrayOf(modeFilter, limit.toString()) else arrayOf(limit.toString())
        readableDatabase.rawQuery(sql, args).use { c ->
            while (c.moveToNext()) {
                out += StudyCard(
                    artifactId = c.getString(0),
                    title = c.getString(1),
                    prompt = c.getString(2),
                    notePreview = c.getString(3),
                    modeHint = c.getString(4),
                    stabilityDays = c.getDouble(5),
                    isDelayedCheck = c.getInt(6) == 1,
                )
            }
        }
        return out
    }

    @Synchronized
    fun markStudyCardReviewed(artifactId: String) {
        val cv = ContentValues().apply { put("reviewed_today", 1) }
        writableDatabase.update("study_pack_cards", cv, "artifact_id=?", arrayOf(artifactId))
    }

    @Synchronized
    fun countDueStudyCards(): Int {
        readableDatabase.rawQuery("SELECT COUNT(*) FROM study_pack_cards WHERE reviewed_today = 0", emptyArray()).use { c ->
            return if (c.moveToFirst()) c.getInt(0) else 0
        }
    }

    @Synchronized
    fun upsertSingleStudyCard(card: StudyCard) {
        if (card.artifactId.isBlank()) return
        val cv = ContentValues().apply {
            put("artifact_id", card.artifactId)
            put("title", card.title.ifBlank { "离线知识点" })
            put("prompt", card.prompt)
            put("note_preview", card.notePreview)
            put("mode_hint", card.modeHint)
            put("stability_days", card.stabilityDays)
            put("is_delayed_check", if (card.isDelayedCheck) 1 else 0)
            put("reviewed_today", 0)
            put("cached_at", System.currentTimeMillis())
        }
        writableDatabase.insertWithOnConflict("study_pack_cards", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }
}
