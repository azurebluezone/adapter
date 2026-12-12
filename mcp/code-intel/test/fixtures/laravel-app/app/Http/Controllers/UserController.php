<?php

namespace App\Http\Controllers;

use App\Models\Post;
use App\Models\User;
use Illuminate\Http\Request;

class UserController extends Controller
{
    public function index(): array
    {
        return User::query()->with('posts')->get()->all();
    }

    public function store(Request $request): User
    {
        $user = new User();
        $user->name = $request->input('name');

        return $user;
    }

    public function show(User $user): array
    {
        return [$user, Post::query()->count()];
    }
}
