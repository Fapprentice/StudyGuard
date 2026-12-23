package com.lianyue.studyguard.mobile

import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import java.util.concurrent.CancellationException
import org.junit.Assert.*
import org.junit.Test

class OnDeviceBrainTest {
    private fun failingLoader(failure: Throwable) = object : ClassLoader(null) {
        override fun loadClass(name: String): Class<*> {
            assertEquals("com.google.mlkit.genai.prompt.Generation", name)
            throw failure
        }
    }

    @Test fun optionalClassAbsenceDiffersFromMissingTransitiveDependency() {
        val absent = ClassNotFoundException("synthetic private path")
        assertEquals(OnDeviceBrain.MlKitStatus.MISSING, OnDeviceBrain.probeMlKit(failingLoader(absent)))
        val broken = NoClassDefFoundError("fixture").apply { initCause(absent) }
        assertEquals(OnDeviceBrain.MlKitStatus.MISSING_DEPENDENCY, OnDeviceBrain.probeMlKit(failingLoader(broken)))
        val missing = CapabilityReport(true, false, "", false)
        val warning = missing.copy(mlKitLinkageFailed = true).summaryText()
        assertNotEquals(missing.summaryText(), warning)
        assertTrue(warning.contains("ML Kit"))
        assertFalse(warning.contains("synthetic"))
    }

    @Test fun unexpectedLoaderFaultsAreNotTreatedAsMissing() {
        for (fault in listOf(
            CancellationException(), IllegalStateException(), SecurityException(),
            ExceptionInInitializerError(), VerifyError(), NoClassDefFoundError("initialization"),
            OutOfMemoryError("synthetic"), ClassNotFoundException("wrapped", CancellationException())
        )) {
            assertSame(fault, assertThrows(fault.javaClass) { OnDeviceBrain.probeMlKit(failingLoader(fault)) })
        }
    }

    @Test fun knownLoopbackFormsBecomeCanonicalNumericEndpoints() {
        for (base in listOf("http://127.0.0.1:8080", "http://localhost:8080", "HTTP://LOCALHOST:8080")) {
            for (suffix in listOf("", "/", "/v1", "/v1/", "/v1/chat/completions", "/v1/chat/completions/")) {
                assertEquals("http://127.0.0.1:8080/v1/chat/completions", OnDeviceBrain.localEndpoint(base + suffix))
            }
        }
        assertEquals("http://127.0.0.1:80/v1/chat/completions", OnDeviceBrain.localEndpoint("http://localhost"))
    }

    @Test fun nonLocalOrAmbiguousEndpointsAreNotAccepted() {
        for (address in listOf(
            "127.0.0.10", "127.0.0.1.example.invalid", "localhost.example.invalid", "localhost@other.invalid",
            "localhost:80@other.invalid", "127.0.0.1:0", "localhost:65536", "localhost:-1", "localhost:",
            "localhost/other", "localhost?next=remote", "localhost#host", "localhost%2fevil", "localhost\\other"
        )) assertNull(OnDeviceBrain.localEndpoint("http://$address"))
        assertNull(OnDeviceBrain.localEndpoint("https://localhost:8080"))
        assertNull(OnDeviceBrain.localEndpoint(""))
    }

    @Test fun localTransportErrorsFallBackWithoutExposingMessages() {
        val notes = mutableListOf<String>()
        assertEquals("ok", OnDeviceBrain.withLocalFallback({ notes += it }) { "ok" })
        assertTrue(notes.isEmpty())
        for (failure in listOf(IOException("private note"), SocketTimeoutException("private text"))) {
            assertNull(OnDeviceBrain.withLocalFallback<String>({ notes += it }) { throw failure })
        }
        assertEquals(2, notes.size)
        assertTrue(notes.all { "Tier 1" in it && "private" !in it })
    }

    @Test fun cancellationInterruptionAndUnexpectedFailuresPropagateThroughProvider() {
        for (failure in listOf(CancellationException(), InterruptedIOException(), IllegalArgumentException(),
            IllegalStateException(), AssertionError(), OutOfMemoryError("synthetic"))) {
            assertSame(failure, assertThrows(failure.javaClass) {
                OnDeviceBrain.withLocalFallback<String>({ fail("unexpected fallback") }) { throw failure }
            })
        }
    }
}
