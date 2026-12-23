package com.lianyue.studyguard.mobile

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class HandoffLanConnectTest {
    @Test fun onlyCanonicalPrivateHttpsEndpointsCanReceiveLocalPairGrant() {
        for (ip in listOf("10.0.2.2","172.16.2.9","172.31.5.2","192.168.5.2"))
            assertEquals(ip,HandoffLanConnect.checkedOrigin("https://"+ip+":55001").host)
        for (o in listOf("http://10.0.2.2:55001","https://localhost:55001","https://8.8.8.8:55001",
            "https://0.0.0.0:55001","https://[::1]:55001","https://10.0.2.2:443","https://10.0.2.2:65536",
            "https://10.0.2.2:55001/","https://10.0.2.2:55001?dest=x","https://10.0.2.2:55001#to","https://name@10.0.2.2:55001",
            "https://010.0.2.2:55001","https://172.32.0.1:55001","https://192.168.5.2.example.org:55001")) {
            assertThrows(o,Exception::class.java){HandoffLanConnect.checkedOrigin(o)}
        }
    }
    @Test fun wrongPurposeOrMissingPinNeverContactsAnEndpoint() {
        val g=JSONObject().put("purpose","growth-h1").put("endpoint","https://10.0.2.2:55001")
            .put("accountId","synthetic").put("deviceId","ph").put("peerId","pc").put("scopeEpoch",1).put("token","x".repeat(43)).put("certDer","")
        assertThrows(Exception::class.java){HandoffLanConnect.invite(g.toString())}
        g.put("purpose","growth-h1-lan-v1");assertThrows(Exception::class.java){HandoffLanConnect.invite(g.toString())}
        g.remove("certDer");assertThrows(Exception::class.java){HandoffLanConnect.invite(g.toString())}
    }
}
