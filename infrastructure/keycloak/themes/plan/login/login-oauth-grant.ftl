<#import "template.ftl" as layout>
<#import "icons.ftl" as icons>
<#-- Consent of a client with "consent required". For AI apps (plan-mcp) it says in plain words what connecting means. -->
<#assign isAiApp = (client.clientId == "plan-mcp")>
<@layout.registrationLayout art="signin" icon="shield"; section>
    <#if section = "header">
        <#if isAiApp>${msg("plan.consent.title")}<#else>${msg("oauthGrantTitle", kcSanitize(advancedMsg(client.name!client.clientId)))?no_esc}</#if>
    <#elseif section = "subtitle">
        <p class="au-sub"><#if isAiApp>${msg("plan.consent.subtitle")}<#else>${msg("oauthGrantRequest")}</#if></p>
    <#elseif section = "form">
        <ul class="au-grants" id="kc-oauth">
            <#if isAiApp>
                <li><@icons.icon "users" 18/><span>${msg("plan.consent.asYou")}</span></li>
                <li><@icons.icon "approve" 18/><span>${msg("plan.consent.approval")}</span></li>
                <li><@icons.icon "clock" 18/><span>${msg("plan.consent.until")}</span></li>
            <#elseif oauth.clientScopesRequested??>
                <#list oauth.clientScopesRequested as clientScope>
                    <li><@icons.icon "check" 18/><span>${advancedMsg(clientScope.consentScreenText)}</span></li>
                </#list>
            </#if>
        </ul>
        <#if isAiApp>
            <p class="hint">${msg("plan.consent.warning")}</p>
        </#if>
        <form class="au-form" action="${url.oauthAction}" method="post">
            <input type="hidden" name="code" value="${oauth.code}">
            <div class="au-actions">
                <button class="btn btn-dark btn-lg" type="submit" name="accept" id="kc-login" value="yes">${msg("plan.consent.allow")}</button>
                <button class="btn btn-lg" type="submit" name="cancel" id="kc-cancel" value="no">${msg("plan.consent.deny")}</button>
            </div>
        </form>
    </#if>
</@layout.registrationLayout>
