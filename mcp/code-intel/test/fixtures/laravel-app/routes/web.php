<?php

use App\Http\Controllers\PostController;
use App\Http\Controllers\UserController;
use Illuminate\Support\Facades\Route;

Route::get('/users', [UserController::class, 'index'])->name('users.index');
Route::post('/users', [UserController::class, 'store']);

Route::prefix('admin')->group(function () {
    Route::get('/users', [UserController::class, 'index'])->name('admin.users.index');
});

Route::middleware('web')->prefix('v2')->group(function () {
    Route::get('/users', [UserController::class, 'index'])->name('v2.users.index');
});

Route::get('/secret', [UserController::class, 'show'])
    ->middleware(['auth', 'verified'])
    ->name('secret');

Route::resource('posts', PostController::class);
