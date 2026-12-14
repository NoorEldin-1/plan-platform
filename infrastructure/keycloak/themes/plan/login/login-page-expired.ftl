<#import "template.ftl" as layout>
<#import "icons.ftl" as icons>
<@layout.registrationLayout art="signin" icon="clock"; section>
    <#if section = "header">
        ${msg("pageExpiredTitle")}
    <#elseif section = "form">
        <p id="instruction1" class="au-sub instruction">
            ${msg("pageExpiredMsg1")} <a class="au-link" id="loginRestartLink" href="${url.loginRestartFlowUrl}">${msg("doClickHere")}</a>.<br/>
            ${msg("pageExpiredMsg2")} <a class="au-link" id="loginContinueLink" href="${url.loginAction}">${msg("doClickHere")}</a>.
        </p>
    </#if>
</@layout.registrationLayout>
