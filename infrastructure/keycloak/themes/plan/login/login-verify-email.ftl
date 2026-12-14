<#import "template.ftl" as layout>
<#import "icons.ftl" as icons>
<#-- Keycloak verifies the address with a link (not a code): this page tells the visitor to open it and offers a resend. -->
<@layout.registrationLayout art="verify" icon="mail" displayInfo=true; section>
    <#if section = "header">
        ${msg("plan.verify.title")}
    <#elseif section = "subtitle">
        <p class="au-sub">${msg("plan.verify.subtitle")} <span class="au-mail" dir="ltr">${user.email}</span></p>
    <#elseif section = "form">
        <div class="au-center" role="status">
            <p class="hint">${msg("plan.verify.hint")}</p>
        </div>
    <#elseif section = "info">
        <p class="au-resend"><span>${msg("emailVerifyInstruction2")}</span> <a class="au-link" id="kc-resend" href="${url.loginAction}">${msg("plan.verify.resend")}</a></p>
        <p class="au-foot"><a class="au-link" href="${url.loginRestartFlowUrl}"><@icons.icon "chevLeft" 12 true/> ${msg("plan.reset.back")}</a></p>
    </#if>
</@layout.registrationLayout>
