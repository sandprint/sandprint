insert into "User"(id,name,email,password,signature) values (900001,'Alice Abebe','alice@example.com','x','Alice sig'),(900002,'Bob Bekele','bob@example.com','y','Bob sig');
insert into "OrganisationClaim"(id,"updatedAt","teamCount","memberCount",flags,"envelopeItemCount","apiRateLimits","documentRateLimits","emailRateLimits","recipientCount","envelopeContentCount","envelopeContentImageCount") values ('claim-a',now(),1,5,'{}',5,'{}','{}','{}',10,5,5),('claim-b',now(),1,5,'{}',5,'{}','{}','{}',10,5,5);
insert into "OrganisationGlobalSettings"(id,"emailDocumentSettings") values ('ogs-a','{}'),('ogs-b','{}');
insert into "OrganisationAuthenticationPortal"(id) values ('portal-a'),('portal-b');
insert into "Organisation"(id,"updatedAt",type,name,url,"ownerUserId","organisationClaimId","organisationGlobalSettingsId","organisationAuthenticationPortalId") values ('org-a',now(),'ORGANISATION','Alice Org','alice-org',900001,'claim-a','ogs-a','portal-a'),('org-b',now(),'PERSONAL','Bob Personal','bob-personal',900002,'claim-b','ogs-b','portal-b');
insert into "TeamGlobalSettings"(id) values ('tgs-a'),('tgs-b');
insert into "Team"(id,name,url,"organisationId","teamGlobalSettingsId") values (800001,'Alice Team','alice-team','org-a','tgs-a'),(800002,'Bob Team','bob-team','org-b','tgs-b');
insert into "OrganisationMember"(id,"updatedAt","userId","organisationId") values ('om-a-a',now(),900001,'org-a'),('om-b-b',now(),900002,'org-b'),('om-a-b',now() + interval '1 minute',900002,'org-a');
insert into "OrganisationGroup"(id,type,"organisationRole","organisationId") values ('og-a-admin','INTERNAL_ORGANISATION','ADMIN','org-a'),('og-a-member','INTERNAL_ORGANISATION','MEMBER','org-a'),('og-b-admin','INTERNAL_ORGANISATION','ADMIN','org-b');
insert into "OrganisationGroupMember"(id,"groupId","organisationMemberId") values ('ogm1','og-a-admin','om-a-a'),('ogm2','og-a-member','om-a-b'),('ogm3','og-b-admin','om-b-b');
insert into "TeamGroup"(id,"organisationGroupId","teamRole","teamId") values ('tg1','og-a-admin','ADMIN',800001),('tg2','og-a-member','MEMBER',800001),('tg3','og-b-admin','ADMIN',800002);
insert into "Session"(id,"sessionToken","userId","expiresAt","updatedAt") values ('s1','tok-a1',900001,now()+interval '1 day',now()),('s2','tok-a2',900001,now()+interval '1 day',now()),('s3','tok-b1',900002,now()+interval '1 day',now());
insert into "Account"(id,"userId",type,provider,"providerAccountId") values ('acc-a',900001,'oauth','google','g-alice'),('acc-b',900002,'oauth','google','g-bob');
insert into "ApiToken"(name,token,"teamId","userId") values ('alice token','tok-api-a',800001,900001),('bob token','tok-api-b',800002,900002);
insert into "Folder"(id,name,"userId","teamId",type) values ('fold-a','Alice folder',900001,800001,'DOCUMENT'),('fold-b','Bob folder',900002,800002,'DOCUMENT');
insert into "Webhook"(id,"webhookUrl","userId","teamId") values ('wh-a','https://alice.example.com/hook',900001,800001),('wh-b','https://bob.example.com/hook',900002,800002);
-- documents
insert into "DocumentData"(id,type,data,"initialData") values ('dd-a1','S3_PATH','alice/contract.pdf','alice/contract.pdf'),('dd-a2','S3_PATH','alice/nda.pdf','alice/nda.pdf'),('dd-b1','S3_PATH','bob/lease.pdf','bob/lease.pdf');
insert into "DocumentMeta"(id) values ('meta-a1'),('meta-a2'),('meta-b1');
insert into "Envelope"(id,"secondaryId",type,"updatedAt",title,source,"internalVersion","userId","teamId","documentMetaId","signatureLevel","folderId") values
 ('env-a1','document_a1','DOCUMENT',now(),'Alice contract','DOCUMENT',2,900001,800001,'meta-a1','SES','fold-a'),
 ('env-a2','document_a2','DOCUMENT',now(),'Alice NDA','DOCUMENT',2,900001,800001,'meta-a2','SES',null),
 ('env-b1','document_b1','DOCUMENT',now(),'Bob lease','DOCUMENT',2,900002,800002,'meta-b1','SES','fold-b');
insert into "EnvelopeItem"(id,title,"documentDataId","envelopeId","order") values ('ei-a1','Contract','dd-a1','env-a1',1),('ei-a2','NDA','dd-a2','env-a2',1),('ei-b1','Lease','dd-b1','env-b1',1);
-- Alice's contract goes to Bob and Carol; Bob's lease goes to Alice
insert into "Recipient"(id,email,name,token,"envelopeId") values (700001,'bob@example.com','Bob Bekele','rt1','env-a1'),(700002,'carol@example.com','Carol','rt2','env-a1'),(700003,'carol@example.com','Carol','rt3','env-a2'),(700004,'alice@example.com','Alice Abebe','rt4','env-b1');
insert into "Field"(id,"recipientId",type,page,"customText",inserted,"secondaryId","envelopeId","envelopeItemId") values (600001,700001,'SIGNATURE',1,'',true,'f1','env-a1','ei-a1'),(600002,700002,'SIGNATURE',1,'',false,'f2','env-a1','ei-a1'),(600003,700004,'SIGNATURE',1,'',true,'f3','env-b1','ei-b1');
insert into "Signature"("recipientId","fieldId","typedSignature") values (700001,600001,'Bob Bekele'),(700004,600003,'Alice Abebe');
