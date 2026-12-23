package cn.folotoy.passport.studio;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import org.junit.Test;

public class PhonePetTest {
    private static String local(String path, boolean main) {
        return PhonePet.assetFor("GET", "https", PhonePet.HOST, path, null, null, main);
    }
    @Test public void onlyPageAndExplicitOfflineAssets() {
        assertEquals("pet.html", local("/pet.html", true));
        assertEquals("phone-pet.js", local("/phone-pet.js", false));
        assertEquals("phone-pet.css", local("/phone-pet.css", false));
        assertEquals("assets/pet/pet_app.js", local("/assets/pet/pet_app.js", false));
        assertEquals("assets/pet/portraits.webp", local("/assets/pet/portraits.webp", false));
        assertEquals("assets/vendor/three.module.min.js", local("/assets/vendor/three.module.min.js", false));
        for (String path : new String[]{"/", "/index.html", "/api/pet", "/mobile-bridge.js",
                "/assets/pet/../vendor/three.module.min.js", "/assets/pet/%70et_app.js", "/assets/pet/future.js"}) {
            assertNull(path, local(path, false));
        }
        assertNull(local("/pet.html", false));
        assertNull(local("/assets/pet/pet_app.js", true));
    }
    @Test public void rejectsOtherOriginsMethodsQueriesAndFragments() {
        String h = PhonePet.HOST;
        for (String origin : new String[]{h + ":443", h + "@example.test", h + ".example.test", "passport.invalid", null}) {
            assertNull(PhonePet.assetFor("GET", "https", origin, "/pet.html", null, null, true));
        }
        assertNull(PhonePet.assetFor("GET", "http", h, "/pet.html", null, null, true));
        assertNull(PhonePet.assetFor("POST", "https", h, "/pet.html", null, null, true));
        assertNull(PhonePet.assetFor("GET", "https", h, "/pet.html", "demo=glance", null, true));
        assertNull(PhonePet.assetFor("GET", "https", h, "/pet.html", null, "frag", true));
        assertNull(PhonePet.assetFor("GET", "https", h, null, null, null, true));
    }
}
