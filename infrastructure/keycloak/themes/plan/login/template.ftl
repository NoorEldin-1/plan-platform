<#import "icons.ftl" as icons>
<#--
  Plane layout of every Keycloak page: the split layout of the design reference (/login and the auth screens).
  Pages call it like the base theme does and may add: art (signin | signup | forgot | verify: which art panel),
  icon (icon of the card heading) and trouble (adds the "Trouble signing in?" line). Sections a page offers:
  header (title), subtitle (a <p class="au-sub">), form, info, socialProviders, show-username (unused: the signed-in user is shown by the layout).
-->
<#macro contactOwner>
    <a class="btn btn-sm" id="contact-owner" href="${properties.contactOwnerHref!'mailto:'}"><@icons.icon "mail" 14/>${msg("plan.contactOwner")}</a>
</#macro>
<#macro registrationLayout bodyClass="" art="signin" icon="key" trouble=false displayInfo=false displayMessage=true displayRequiredFields=false>
<#assign isSignin = (art == "signin")>
<#assign ptIcons = {"signup": ["shield", "users", "bolt"], "verify": ["mail", "clock"], "forgot": ["lock", "clock"]}>
<#assign ptCounts = {"signup": 3, "verify": 2, "forgot": 2}>
<!DOCTYPE html>
<html class="${properties.kcHtmlClass!}"<#if realm.internationalizationEnabled> lang="${locale.currentLanguageTag}" dir="${(locale.rtl)?then('rtl','ltr')}"<#else> lang="en" dir="ltr"</#if>>

<head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex, nofollow">
    <meta name="color-scheme" content="light dark">
    <title>${msg("loginTitle",(realm.displayName!''))}</title>
    <link rel="icon" type="image/svg+xml" href="${url.resourcesPath}/img/favicon.svg" />
    <#if properties.styles?has_content>
        <#list properties.styles?split(' ') as style>
            <link href="${url.resourcesPath}/${style}" rel="stylesheet" />
        </#list>
    </#if>
    <#if properties.scripts?has_content>
        <#list properties.scripts?split(' ') as script>
            <script src="${url.resourcesPath}/${script}" type="text/javascript"></script>
        </#list>
    </#if>
    <script type="importmap">
        {
            "imports": {
                "rfc4648": "${url.resourcesCommonPath}/vendor/rfc4648/rfc4648.js"
            }
        }
    </script>
    <#if scripts??>
        <#list scripts as script>
            <script src="${script}" type="text/javascript"></script>
        </#list>
    </#if>
    <#if url.ssoLoginInOtherTabsUrl??>
    <script type="module">
        import { startSessionPolling } from "${url.resourcesPath}/js/authChecker.js";

        startSessionPolling(
          "${url.ssoLoginInOtherTabsUrl?no_esc}"
        );
    </script>
    </#if>
</head>

<body class="${properties.kcBodyClass!} ${bodyClass}">
<div class="au-pg <#if isSignin>hm-login<#else>au-split</#if>">
    <aside class="<#if isSignin>hm-login-art<#else>au-art</#if>">
        <div class="brandmark"><span class="logo"><@icons.icon "layers" 17/></span><span>Plane</span></div>
        <div class="<#if isSignin>hm-tagline<#else>au-tag</#if>">
            <p class="plan-tag-h">
                <#list 1..(isSignin?then(4, 3)) as n>
                    <span>${msg("plan.art.${art}.tag${n?c}")}</span>
                </#list>
            </p>
            <p>${msg("plan.art.${art}.text")}</p>
        </div>
        <#if isSignin>
            <div class="hm-art-cards">
                <div class="hm-art-card">
                    <div class="row between"><b>${msg("plan.art.project")}</b><span class="badge b-green">${msg("plan.art.onTrack")}</span></div>
                    <div class="progress" style="margin-top:12px"><span style="width:68%"></span></div>
                    <div class="row between muted" style="margin-top:8px;font-size:12px"><span>68%</span><span>${msg("plan.art.due")}</span></div>
                </div>
                <div class="hm-art-card sm">
                    <div class="row"><@icons.icon "approve" 18/><div><b>${msg("plan.art.approvals")}</b><div class="muted" style="font-size:12px">${msg("plan.art.approvalItem")}</div></div></div>
                </div>
            </div>
        <#else>
            <ul class="au-pts">
                <#list 1..(ptCounts[art]) as n>
                    <li><@icons.icon ptIcons[art][n - 1] 18/><div><b>${msg("plan.art.${art}.pt${n?c}.title")}</b><span>${msg("plan.art.${art}.pt${n?c}.text")}</span></div></li>
                </#list>
            </ul>
        </#if>
        <div class="<#if isSignin>hm-art-foot<#else>au-art-foot</#if>">${msg("plan.art.foot")}</div>
    </aside>

    <main class="<#if isSignin>hm-login-main<#else>au-main</#if>" id="main" tabindex="-1">
        <div class="<#if isSignin>hm-login-tools<#else>au-tools</#if>">
            <#if realm.internationalizationEnabled && locale.supported?size gt 1>
                <#list locale.supported as l>
                    <#if l.languageTag != locale.currentLanguageTag>
                        <a class="btn btn-ghost btn-icon" id="kc-locale-switch" href="${l.url}" lang="${l.languageTag}" hreflang="${l.languageTag}" aria-label="${l.label}" title="${l.label}"><@icons.icon "globe" 18/></a>
                        <#break>
                    </#if>
                </#list>
            </#if>
            <button type="button" class="btn btn-ghost btn-icon" id="plan-theme-toggle" data-plan-theme aria-label="${msg("plan.toggleTheme")}" title="${msg("plan.toggleTheme")}"><span class="plan-icon-moon"><@icons.icon "moon" 18/></span><span class="plan-icon-sun"><@icons.icon "sun" 18/></span></button>
        </div>

        <div class="<#if isSignin>hm-login-card<#else>au-card</#if>" id="kc-content" aria-live="polite">
            <#-- Messages (invalid credentials, expired link, suspended account, ...). -->
            <#if displayMessage && message?has_content && (message.type != 'warning' || !isAppInitiatedAction??)>
                <#assign tone = {"error": "danger", "warning": "warn", "success": "success", "info": "info"}[message.type]!"info">
                <#assign suspended = (message.type == "error" && message.summary == msg("accountDisabledMessage"))>
                <div class="banner ${tone}" id="kc-message" role="${(tone == 'danger')?then('alert', 'status')}">
                    <@icons.icon (suspended?then("ban", (tone == "danger")?then("alert", (tone == "success")?then("check", "info")))) 18/>
                    <div>
                        <#if suspended>
                            <b>${msg("plan.suspended.title")}</b>
                            <div style="margin-top:2px">${msg("plan.suspended.text")}</div>
                            <div class="row wrap" style="margin-top:8px"><@contactOwner/></div>
                        <#else>
                            <div class="alert-${message.type}">${kcSanitize(message.summary)?no_esc}</div>
                        </#if>
                    </div>
                </div>
            </#if>

            <div class="au-ico" style="<#if displayMessage && message?has_content>margin-top:16px</#if>"><@icons.icon icon 24/></div>
            <h1 class="au-h" id="kc-page-title"><#nested "header"></h1>
            <#nested "subtitle">

            <#if auth?has_content && auth.showUsername() && !auth.showResetCredentials()>
                <div class="au-user" id="kc-username">
                    <span class="au-mail" id="kc-attempted-username" dir="ltr">${auth.attemptedUsername}</span>
                    <a class="au-link" id="reset-login" href="${url.loginRestartFlowUrl}">${msg("restartLoginTooltip")}</a>
                </div>
            </#if>

            <#nested "form">

            <#if auth?has_content && auth.showTryAnotherWayLink()>
                <form id="kc-select-try-another-way-form" action="${url.loginAction}" method="post">
                    <input type="hidden" name="tryAnotherWay" value="on"/>
                    <button type="submit" class="btn btn-ghost btn-sm au-block" id="try-another-way">${msg("doTryAnotherWay")}</button>
                </form>
            </#if>

            <#nested "socialProviders">

            <#if displayInfo>
                <div id="kc-info" class="au-foot">
                    <div id="kc-info-wrapper"><#nested "info"></div>
                </div>
            </#if>

            <#if trouble>
                <p class="hint au-trouble">${msg("plan.trouble")} <a href="${properties.contactOwnerHref!'mailto:'}">${msg("plan.troubleLink")}</a></p>
            </#if>
        </div>
    </main>
</div>
</body>
</html>
</#macro>
