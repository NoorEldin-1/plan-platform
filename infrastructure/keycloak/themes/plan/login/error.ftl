<#import "template.ftl" as layout>
<#import "icons.ftl" as icons>
<#-- Errors (expired links, invalid requests, a disabled account reached outside the login form, ...). -->
<@layout.registrationLayout art="signin" icon="alert" displayMessage=false; section>
    <#if section = "header">
        ${msg("plan.error.title")}
    <#elseif section = "form">
        <#assign suspended = (message.summary == msg("accountDisabledMessage"))>
        <div id="kc-error-message">
            <#if suspended>
                <div class="banner danger" role="alert">
                    <@icons.icon "ban" 18/>
                    <div>
                        <b>${msg("plan.suspended.title")}</b>
                        <div style="margin-top:2px">${msg("plan.suspended.text")}</div>
                        <div class="row wrap" style="margin-top:8px"><@layout.contactOwner/></div>
                    </div>
                </div>
            <#else>
                <p class="au-sub instruction">${kcSanitize(message.summary)?no_esc}</p>
            </#if>
            <#if skipLink??>
            <#else>
                <div class="au-actions au-actions-stack">
                    <#if client?? && client.baseUrl?has_content>
                        <a class="btn btn-dark btn-lg au-block" id="backToApplication" href="${client.baseUrl}">${kcSanitize(msg("plan.error.back"))?no_esc}</a>
                    </#if>
                </div>
            </#if>
        </div>
    </#if>
</@layout.registrationLayout>
