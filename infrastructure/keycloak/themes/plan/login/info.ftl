<#import "template.ftl" as layout>
<#import "icons.ftl" as icons>
<@layout.registrationLayout art="signin" icon="check" displayMessage=false; section>
    <#if section = "header">
        <#if messageHeader??>
            ${kcSanitize(msg("${messageHeader}"))?no_esc}
        <#else>
            ${message.summary}
        </#if>
    <#elseif section = "form">
        <div id="kc-info-message">
            <p class="au-sub instruction"><#if messageHeader??>${message.summary}</#if><#if requiredActions??><#list requiredActions>: <b><#items as reqActionItem>${kcSanitize(msg("requiredAction.${reqActionItem}"))?no_esc}<#sep>, </#items></b></#list></#if></p>
            <#if skipLink??>
            <#else>
                <div class="au-actions au-actions-stack">
                    <#if pageRedirectUri?has_content>
                        <a class="btn btn-dark btn-lg au-block" href="${pageRedirectUri}">${kcSanitize(msg("plan.error.back"))?no_esc}</a>
                    <#elseif actionUri?has_content>
                        <a class="btn btn-dark btn-lg au-block" href="${actionUri}">${kcSanitize(msg("proceedWithAction"))?no_esc}</a>
                    <#elseif (client.baseUrl)?has_content>
                        <a class="btn btn-dark btn-lg au-block" href="${client.baseUrl}">${kcSanitize(msg("plan.error.back"))?no_esc}</a>
                    </#if>
                </div>
            </#if>
        </div>
    </#if>
</@layout.registrationLayout>
