package matter.phone

import java.io.File
import java.util.concurrent.Executor
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PhoneRulesTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun theClipboardIsReadWithinFiveSecondsOfAPress() {
        assertTrue(clipboardReadable(pressedAt = 1_000, now = 1_000, exploring = false))
        assertTrue(clipboardReadable(pressedAt = 1_000, now = 6_000, exploring = false))
        assertFalse(clipboardReadable(pressedAt = 1_000, now = 6_001, exploring = false))
        assertFalse(clipboardReadable(pressedAt = null, now = 1_000, exploring = false))
    }

    @Test fun aScreenReadersClickIsNoPressSoTheClipboardAsksForNone() {
        assertTrue(clipboardReadable(pressedAt = null, now = 1_000, exploring = true))
        assertTrue(clipboardReadable(pressedAt = 1_000, now = 60_000, exploring = true))
    }

    @Test fun aLaterComputerWithTheShownFingerprintKeepsThePage() {
        assertEquals("shown", pageToShow("shown", mapOf(0 to "other", 1 to "shown")) { it })
    }

    @Test fun noMatchChoosesTheFirstRosterMemberByFingerprint() {
        assertEquals("first", pageToShow("shown", mapOf(0 to "first", 1 to "second", 2 to "first")) { it })
        assertEquals("first", pageToShow(null, mapOf(0 to "first", 1 to "second")) { it })
    }

    @Test fun laterAnswerFromEarlierRosterMemberWins() {
        val answers = listOf(1 to "fast", 0 to "slow")
        assertEquals("slow", pageToShow(null, answers.toMap()) { it })
    }

    @Test fun firstPageOpensWhileALowerRankIsStillPending() {
        assertEquals("first", firstPageReady(mapOf(0 to "first"), setOf(1)))
    }

    @Test fun firstPageWaitsForTheHigherRank() {
        assertNull(firstPageReady(mapOf(1 to "fast"), setOf(0)))
        assertEquals("fast", firstPageReady(mapOf(1 to "fast"), emptySet()))
    }

    @Test fun aFailedRefreshLeavesTheKeptPageAsItWas() {
        assertEquals(RefreshFailureView.KEEP_PAGE,
            refreshFailureView(hasKeptPage = true, FailureCode.PHONE_PAGE_UNREADABLE))
    }

    @Test fun aFailedRefreshWithoutAKeptPageOffersRecoveryOnWelcome() {
        assertEquals(RefreshFailureView.WELCOME_WITH_RETRY,
            refreshFailureView(hasKeptPage = false, FailureCode.PHONE_PAGE_UNREADABLE))
        assertEquals(RefreshFailureView.WELCOME,
            refreshFailureView(hasKeptPage = false, FailureCode.COMPUTERS_UNREADABLE))
    }

    @Test fun backWithoutAHandlerLeavesOnlyOnTheSecondPressForTheSamePage() {
        assertEquals(PageBack.MISSING_HANDLER, pageBack("null", 1, 1, null, navigationPending = false))
        assertEquals(PageBack.LEAVE, pageBack(null, 1, 1, 1, navigationPending = false))
        assertEquals(PageBack.MISSING_HANDLER, pageBack("null", 2, 2, 1, navigationPending = false))
    }

    @Test fun backHonorsAHandlerOnTheCurrentPageAndIgnoresAnAnswerDuringNavigation() {
        assertEquals(PageBack.LEAVE, pageBack("false", 1, 1, null, navigationPending = false))
        assertEquals(PageBack.HANDLED, pageBack("true", 1, 1, 1, navigationPending = false))
        assertEquals(PageBack.IGNORE, pageBack("false", 1, 2, 1, navigationPending = false))
        assertEquals(PageBack.IGNORE, pageBack("false", 2, 2, 2, navigationPending = true))
    }

    @Test fun aBackGestureTellsThePageHowFarItIsAndWhenItIsCancelled() {
        assertEquals("window.matterBackPreview?.(0.0)", backPreview(0f))
        assertEquals("window.matterBackPreview?.(0.25)", backPreview(0.25f))
        assertEquals("window.matterBackPreview?.(null)", backPreview(null))
    }

    @Test fun theSystemTakesBackOnlyWhereThePageInFrontSaysItLeaves() {
        assertTrue(systemTakesBack(pageLeaves = true, pairing = false))
        assertFalse(systemTakesBack(pageLeaves = false, pairing = false))
        assertFalse(systemTakesBack(pageLeaves = true, pairing = true))
    }

    @Test fun offlineOffersNoReplacementForTheShownPage() {
        assertNull(pageToShow<String>("shown", emptyMap()) { it })
        assertNull(pageToShow<String>(null, emptyMap()) { it })
    }

    @Test fun welcomeOffersPairAgainAlongsideForgetForARefusedComputer() {
        for (code in listOf(FailureCode.COMPUTER_UNPAIRED, FailureCode.COMPUTER_NOT_THE_SAME)) {
            val welcome = welcomeRecovery(PhoneFailure(code), retry = false, forget = "studio")
            assertTrue(code.name, welcome.optBoolean("pairAgain"))
            assertEquals("studio", welcome.getString("forget"))
        }
    }

    @Test fun welcomeOmitsPairAgainWithoutBothARefusalAndForget() {
        assertFalse(welcomeRecovery(PhoneFailure(FailureCode.COMPUTER_UNPAIRED), retry = false, forget = null)
            .has("pairAgain"))
        assertFalse(welcomeRecovery(PhoneFailure(FailureCode.HOME_FILE_WRITE_FAILED), retry = false, forget = "studio")
            .has("pairAgain"))
    }

    @Test fun cleanupDeletesInterruptedStagesAndPagesWithNoOwner() {
        val root = temp.newFolder()
        val cache = PageCache(root, Executor { it.run() })
        val origin = pairLink("https://computer.example/pair#link").origin
        val fixtures = mapOf(
            "shown" to "G7Ho1XwywrvNO-hGHpGaB9qwAXxCf57dxud5WdbdsH0",
            "offline" to "w7jnHw9khvhT2-xGZFG8zV_WJHL1809tEMsQ3gqM4x8",
            "obsolete" to "kHE80q4HcAotXKgJHICxh2TuQpFww77v2ZFnv8U7Xn0",
        )
        for ((body, page) in fixtures) {
            val list = PageList.parse(org.json.JSONObject("""{"build":"build","page":"$page","files":["/"]}"""))
            cache.keep(list, origin, { _, _ ->
                answer(200, body, mapOf("content-security-policy" to listOf("default-src 'none'")))
            }) { true }
        }
        val stage = File(root, "incoming-interrupted").apply { mkdir() }
        File(stage, "partial").writeText("incomplete")
        cache.prune(listOf(fixtures.getValue("offline")), fixtures.getValue("shown"))
        assertNotNull(cache.held(fixtures.getValue("shown")))
        assertNotNull(cache.held(fixtures.getValue("offline")))
        assertNull(cache.held(fixtures.getValue("obsolete")))
        assertFalse(stage.exists())
    }

    @Test fun theOwnersDeviceNameTakesPrecedenceOverTheRetailName() {
        assertEquals("Travel phone", deviceName(" Travel phone ", {
            throw AssertionError("Looked up the retail name despite a configured name")
        }, "MX-9100"))
    }

    @Test fun theRetailNameTakesPrecedenceOverTheModelCode() {
        assertEquals("Pixel 9", deviceName(" ", { " Pixel 9 " }, "MX-9100"))
    }

    @Test fun theModelCodeIsUsedWhenThereIsNoDisplayName() {
        assertEquals("MX-9100", deviceName(null, { "" }, "MX-9100"))
    }

    @Test fun externalLinksAllowOnlyWebAndEmailAddresses() {
        for (url in listOf("https://host.example/page", "http://host.example", "mailto:person@example.com")) {
            assertEquals(url, externalLink(url)?.toString())
        }
        for (url in listOf("intent://host.example", "file:///tmp/index.html", "javascript:alert(1)",
            "tel:555555", "https:/missing-host", "//relative.example", "mailto:", "mailto://host.example")) {
            assertNull(externalLink(url))
        }
    }

    @Test fun shareReadsOnlyTheThreeServedOrigins() {
        val id = "f671df5d-3cca-417b-9a90-1c5ed2556ff3"
        assertEquals(ServedAddress(ServedOrigin.MATTER, "/bundle.css", null),
            shareAddress("https://matter.localhost/bundle.css"))
        assertEquals(ServedAddress(ServedOrigin.FILES, "/computers/$id/a%20b", "copy=1"),
            shareAddress("https://files.localhost/computers/$id/a%20b?copy=1#preview"))
        assertEquals(ServedAddress(ServedOrigin.MCP_APPS, "/computers/$id/app", null),
            shareAddress("https://mcp-apps.localhost/computers/$id/app"))

        for (url in listOf("https://matter.localhost.example/a", "https://matter.localhost@elsewhere.test/a",
            "https://elsewhere.test@matter.localhost/a", "https://matter.localhost:444/a",
            "http://matter.localhost/a", "file:///bundle.css", "//files.localhost/a")) {
            assertNull(url, shareAddress(url))
        }
    }

    @Test fun aForwardedSharePathCannotReplaceThePairedHost() {
        val id = "f671df5d-3cca-417b-9a90-1c5ed2556ff3"
        val address = checkNotNull(shareAddress(
            "https://matter.localhost/computers/$id//elsewhere.test/file?copy=1"))
        val path = checkNotNull(computerPath(address.origin, address.path))
        val paired = pairLink("https://computer.example:8443/pair#link").origin.uri
        assertEquals(id, path.id)
        assertEquals("https://computer.example:8443//elsewhere.test/file?copy=1",
            at(paired, path.path, address.query).toString())
    }

    @Test fun openingAnExternalLinkAnswersWhetherAnAppOpenedIt() {
        assertFalse(openExternal("file:///private/file") { error("A forbidden link reached the launcher") })
        assertFalse(openExternal("mailto:person@example.com") { false })
        assertTrue(openExternal("https://host.example/page") { it.host == "host.example" })
    }
}
