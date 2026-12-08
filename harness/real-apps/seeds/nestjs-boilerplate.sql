insert into file(id,path) values ('f0000001-0000-0000-0000-000000900001','/uploads/alice-900001.jpg'),('f0000002-0000-0000-0000-000000900002','/uploads/bob-900002.jpg');
insert into "user"(id,email,password,"firstName","lastName","photoId","roleId","statusId") values (900001,'alice@example.com','x','Alice','Abebe','f0000001-0000-0000-0000-000000900001',2,1),(900002,'bob@example.com','y','Bob','Bekele','f0000002-0000-0000-0000-000000900002',2,1);
insert into session(hash,"userId") select md5(random()::text), u from unnest(array[900001,900001,900002]) u;
